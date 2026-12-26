// A stand-in for DeepSeek, following its documented format, so tests cost nothing.
import http from 'node:http';
export const seen = [];
export function mock(port) {
  const s = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://x').pathname;
    if (req.method === 'GET') {
      if (pathname.endsWith('/user/balance')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '12.34', granted_balance: '0', topped_up_balance: '12.34' }] }));
      }
      if (pathname.endsWith('/me')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ balance: { available_usd: 15.5, reserved_usd: 0.1 }, tier: { name: 'pro' }, concurrency: { limit: 4, in_use: 0 } }));
      }
      if (pathname.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ object: 'list', data: [] }));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end('{}');
    }
    let t = ''; for await (const c of req) t += c;
    const b = JSON.parse(t || '{}'); seen.push(b);
    const last = b.messages.at(-1).content, ask = typeof last === 'string' ? last : last.at(-1).text;
    const usage = { prompt_tokens: 1000, completion_tokens: 500, prompt_cache_hit_tokens: 200, prompt_cache_miss_tokens: 800 };
    if (ask.includes('FAIL')) { res.writeHead(402); return res.end('{"error":{"message":"Insufficient Balance"}}'); }
    if (!b.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: { content: 'A test title' } }], usage })); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const w = o => res.write(`data: ${JSON.stringify({ usage: null, ...o })}\n\n`), wait = ms => new Promise(r => setTimeout(r, ms));
    res.write(': keep-alive\n\n');
    if (b.thinking?.type === 'enabled' || b.reasoning_effort === 'high') for (const x of ['Let me think ', 'about this.']) { w({ choices: [{ delta: { reasoning_content: x } }] }); await wait(30); }
    const final = {};
    if (b.tools) { w({ choices: [{ delta: {}, server_tool_event: { type: 'call_started', action: { type: 'search', queries: ['news'] } } }] }); await wait(60);
      final.annotations = [{ type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'Example', start_index: 0, end_index: 5 } }, { type: 'url_citation', url_citation: { url: 'javascript:alert(1)', title: 'Bad' } }]; final.server_tool_calls = [{ index: 0, calls: [] }]; }
    const answer = ask.includes('SLOW') ? 'word '.repeat(400) : 'Here is **bold**, `a < b` and <img src=x onerror=alert(1)>.\n\n## Steps\n\n1. First\n   - nested\n2. Second [link](https://example.com)\n\n| Item | Cost |\n|---|---|\n| Tea | 2 |\n\n```js\nconst a = "<b>";\n\nconsole.log(a);\n```\n\nDone. [bad](javascript:alert(1))';
    for (let i = 0; i < answer.length && !res.destroyed; i += 12) { w({ choices: [{ delta: { content: answer.slice(i, i + 12) } }] }); await wait(ask.includes('SLOW') ? 25 : 4); }
    w({ choices: [{ delta: final, finish_reason: 'stop' }], usage }); res.end('data: [DONE]\n\n');
  });
  return new Promise(r => s.listen(port, '127.0.0.1', () => r(s)));
}
if (process.argv[2]) await mock(Number(process.argv[2]));
