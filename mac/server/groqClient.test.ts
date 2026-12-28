import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_GROQ_MODEL,
  DEFAULT_GROQ_VISION_MODEL,
  GROQ_API_URL,
  groqChat,
  stripJsonCodeFences,
} from './groqClient.ts';

test('stripJsonCodeFences unwraps fenced JSON cleanly', () => {
  assert.equal(stripJsonCodeFences('```json\n{"a":1}\n```'), '{"a":1}');
  assert.equal(stripJsonCodeFences('{"a":2}'), '{"a":2}');
});

test('groqChat defaults to openai/gpt-oss-120b and sends json_object format', async () => {
  assert.equal(DEFAULT_GROQ_MODEL, 'openai/gpt-oss-120b');
  let capturedUrl = '';
  let capturedAuth = '';
  let capturedBody: Record<string, unknown> = {};

  const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    const headers = new Headers(init?.headers);
    capturedAuth = headers.get('Authorization') || '';
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '```json\n{"headline":"Test","summary":"Done"}\n```' } }],
        usage: { total_tokens: 42 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const res = await groqChat({
    apiKey: 'gsk_test_1234567890',
    prompt: 'Summarize this',
    jsonMode: true,
    fetchImpl: mockFetch as typeof fetch,
  });

  assert.equal(capturedUrl, GROQ_API_URL);
  assert.equal(capturedAuth, 'Bearer gsk_test_1234567890');
  assert.equal(capturedBody.model, 'openai/gpt-oss-120b');
  assert.deepEqual(capturedBody.response_format, { type: 'json_object' });
  assert.equal(res.ok, true);
  assert.equal(res.model, 'openai/gpt-oss-120b');
  assert.equal(res.text, '{"headline":"Test","summary":"Done"}');
  assert.equal(res.usage?.total_tokens, 42);
});

test('groqChat defaults to qwen/qwen3.8-27b and sends image_url data URL when imageBase64 is passed', async () => {
  assert.equal(DEFAULT_GROQ_VISION_MODEL, 'qwen/qwen3.8-27b');
  let capturedBody: Record<string, unknown> = {};

  const mockFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(
      JSON.stringify({ choices: [{ message: { content: 'Terminal khula hai.' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const res = await groqChat({
    apiKey: 'gsk_test_vision',
    prompt: 'What is on screen?',
    imageBase64: 'AAAA',
    imageMimeType: 'image/jpeg',
    fetchImpl: mockFetch as typeof fetch,
  });

  assert.equal(res.ok, true);
  assert.equal(res.model, 'qwen/qwen3.8-27b');
  assert.equal(capturedBody.model, 'qwen/qwen3.8-27b');
  const msgs = capturedBody.messages as Array<{ content: Array<{ type: string; image_url?: { url: string } }> }>;
  assert.equal(msgs[0].content[1].type, 'image_url');
  assert.equal(msgs[0].content[1].image_url?.url, 'data:image/jpeg;base64,AAAA');
});
