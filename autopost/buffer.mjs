// Talks to Buffer's public API: https://developers.buffer.com
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const apiUrl = 'https://api.buffer.com';
const uploadUrl = 'https://uploads.buffer.com/uploads';
const singleUploadLimit = 95 * 1024 * 1024;

export class BufferError extends Error {
  constructor(message, code = '') {
    super(message);
    this.name = 'BufferError';
    this.code = code;
  }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const base64 = value => Buffer.from(value, 'utf8').toString('base64');

export function createBuffer({ apiKey, fetcher = fetch, wait = pause, log = () => {} }) {
  if (!apiKey) {
    throw new BufferError('BUFFER_API_KEY is missing. Add it under Settings → Secrets and variables → Actions.');
  }
  const authorization = { Authorization: 'Bearer ' + apiKey };

  // Retries network failures, rate limits and temporary server errors a few times.
  async function send(url, { timeoutMs = 60_000, ...options }, label) {
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await fetcher(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        if (attempt < 2) {
          await wait(5_000 * 2 ** attempt);
          continue;
        }
        throw new BufferError(`${label}: could not reach Buffer (${error.message}).`);
      }
      if ([429, 502, 503, 504].includes(response.status) && attempt < 2) {
        const seconds = Number(response.headers.get('retry-after'));
        const delay = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 5_000 * 2 ** attempt;
        if (delay <= 120_000) {
          await response.body?.cancel();
          log(`${label}: Buffer asked us to wait ${Math.ceil(delay / 1000)} s.`);
          await wait(delay);
          continue;
        }
      }
      return response;
    }
  }

  async function graphql(query, variables, label) {
    const response = await send(apiUrl, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    }, label);
    const body = await response.json().catch(() => null);
    const failure = body?.errors?.[0];
    if (failure) {
      const code = failure.extensions?.code ?? '';
      const hint = code === 'UNAUTHORIZED' ? ' Check the BUFFER_API_KEY secret.'
        : code === 'RATE_LIMIT_EXCEEDED' ? ' Buffer API limit reached; try again later.' : '';
      throw new BufferError(`${label}: ${String(failure.message).replace(/([^.!?])$/, '$1.')}${hint}`, code);
    }
    if (!response.ok || !body?.data) throw new BufferError(`${label}: Buffer returned HTTP ${response.status}.`);
    return body.data;
  }

  async function organizations() {
    const data = await graphql('query Organizations { account { organizations { id name } } }', {},
      'Reading the Buffer account');
    return data.account?.organizations ?? [];
  }

  async function channels(organizationId) {
    const data = await graphql(`query Channels($input: ChannelsInput!) {
      channels(input: $input) { id name displayName service isDisconnected isLocked isQueuePaused }
    }`, { input: { organizationId } }, 'Reading the Buffer channels');
    return data.channels ?? [];
  }

  async function scheduledPosts(organizationId, channelId) {
    const posts = [];
    let after = null;
    for (let page = 0; page < 5; page++) {
      const data = await graphql(`query Scheduled($input: PostsInput!, $after: String) {
        posts(first: 50, after: $after, input: $input) {
          edges { node { id dueAt channelId } }
          pageInfo { hasNextPage endCursor }
        }
      }`, {
        input: { organizationId, filter: { channelIds: [channelId], status: ['scheduled'] } }, after,
      }, 'Reading scheduled Buffer posts');
      posts.push(...(data.posts?.edges ?? []).map(edge => edge.node).filter(Boolean));
      if (!data.posts?.pageInfo?.hasNextPage) break;
      after = data.posts.pageInfo.endCursor;
    }
    return posts;
  }

  async function waitUntilReady(asset, organizationId, name) {
    let status = asset.status ?? 'ready';
    let delay = 5_000;
    const deadline = Date.now() + 15 * 60_000;
    while (status === 'processing') {
      if (Date.now() > deadline) throw new BufferError(`Buffer was still processing ${name} after 15 minutes.`);
      await wait(delay);
      delay = Math.min(delay * 2, 60_000);
      try {
        const data = await graphql(`query Assets($input: AssetsInput!) {
          assets(input: $input) { edges { node { id status } } }
        }`, { input: { organizationId, ids: [asset.id] } }, 'Checking ' + name);
        status = data.assets?.edges?.find(edge => edge?.node?.id === asset.id)?.node?.status ?? 'missing';
      } catch (error) {
        // If the status check itself is unavailable, give Buffer a minute and let createPost decide.
        log(`${error.message} Waiting 60 s instead.`);
        await wait(60_000);
        return asset.id;
      }
    }
    if (status !== 'ready') throw new BufferError(`Buffer could not process ${name} (status: ${status}).`);
    return asset.id;
  }

  async function upload(file, organizationId) {
    const name = basename(file);
    const bytes = await readFile(file);
    if (bytes.length > singleUploadLimit) throw new BufferError(`${name} is larger than 95 MB.`);
    const response = await send(uploadUrl, {
      method: 'POST',
      timeoutMs: 300_000,
      headers: {
        ...authorization,
        'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Length': String(bytes.length),
        'Upload-Metadata': `filename ${base64(name)},organizationId ${base64(organizationId)}`,
      },
      body: bytes,
    }, 'Uploading ' + name);
    const asset = await response.json().catch(() => null);
    if (![200, 201].includes(response.status) || typeof asset?.id !== 'string') {
      const reason = asset?.message ?? asset?.error ?? '';
      throw new BufferError(`Uploading ${name}: Buffer returned HTTP ${response.status}${reason ? ` (${reason})` : ''}.`);
    }
    return waitUntilReady(asset, organizationId, name);
  }

  async function createPost(input) {
    const data = await graphql(`mutation CreatePost($input: CreatePostInput!) {
      createPost(input: $input) {
        __typename
        ... on PostActionSuccess { post { id dueAt } }
        ... on MutationError { message }
      }
    }`, { input }, 'Scheduling the post');
    const result = data.createPost;
    if (result?.post?.id) return result.post;
    throw new BufferError(`Buffer did not schedule the post: ${result?.message ?? result?.__typename ?? 'no reason given'}`,
      result?.__typename ?? '');
  }

  // One post's result: status is scheduled, sending, sent, error, draft or needs_approval. Null when Buffer no longer has it.
  async function post(id) {
    try {
      const data = await graphql(`query Post($input: PostInput!) {
        post(input: $input) { id status dueAt sentAt externalLink error { message } }
      }`, { input: { id } }, 'Reading a Buffer post');
      return data.post ?? null;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  // Removes a post that has not gone out yet. A post Buffer no longer has counts as removed.
  async function deletePost(id) {
    let data;
    try {
      data = await graphql(`mutation DeletePost($input: DeletePostInput!) {
        deletePost(input: $input) {
          __typename
          ... on DeletePostSuccess { id }
          ... on VoidMutationError { message }
        }
      }`, { input: { id } }, 'Removing a Buffer post');
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
    const result = data.deletePost;
    if (result?.__typename === 'DeletePostSuccess' || isNotFound({ message: result?.message ?? '' })) return;
    throw new BufferError(`Buffer did not remove the post: ${result?.message ?? result?.__typename ?? 'no reason given'}`);
  }

  return { organizations, channels, scheduledPosts, upload, createPost, post, deletePost };
}

function isNotFound(error) {
  return error.code === 'NOT_FOUND' || /not found|does not exist|no longer exists/i.test(error.message);
}
