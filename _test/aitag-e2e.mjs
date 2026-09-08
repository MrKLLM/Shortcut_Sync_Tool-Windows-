/**
 * _test/aitag-e2e.mjs —— AI 打标端到端验证（不花真钱：本地 mock OpenAI 兼容接口）
 *
 * 链路：tagAsync → buildIndex → PS 缩图 → mock 视觉接口 → 解析 JSON →
 *       imgidx setMeta/setCaption + ai-tags.json 记录
 * 断言：首轮 3 张全打上 / 增量跳过 / 覆盖重打会摘旧 AI 标签 / 停止立即生效 /
 *       key 只回尾号 / kw 搜描述能命中 / tagsAll 过滤能命中
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

process.chdir(path.resolve(import.meta.dirname, '..'));
const { tagAsync, aiStats, requestStop, saveAiConfig, aiConfig } = await import('../server/lib/aitag.js');
const { buildIndex, queryIndex } = await import('../server/lib/imgidx.js');

let failed = 0;
const check = (label, ok, extra = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '：' + extra : ''}`);
};
const sleep = (ms) => delay(ms);

/** 等一轮打标结束 */
async function waitDone() {
  let s = aiStats();
  for (let i = 0; i < 300 && s.tagging; i++) { await sleep(100); s = aiStats(); }
  return s;
}

/* ---------- mock 视觉接口：可数调用次数、可变返回内容 ---------- */
const LIB = path.join(os.tmpdir(), 'flat-aitag-test', 'lib');
fs.rmSync(path.dirname(LIB), { recursive: true, force: true });
fs.mkdirSync(LIB, { recursive: true });

const mock = { calls: 0, auth: '', holdNext: false, _release: null };
const server = http.createServer(async (req, res) => {
  let body = '';
  req.on('data', (b) => { body += b; });
  req.on('end', async () => {
    mock.calls++;
    mock.auth = req.headers.authorization || '';
    if (mock.holdNext) {
      // 挂住这一次请求，测试放行后才返回（用于确定性的"处理中停止"场景）
      mock.holdNext = false;
      await new Promise((r) => { mock._release = r; setTimeout(r, 8000); });
    }
    // 前 3 次返回「首批」，之后返回「二批」——用来验证覆盖重打真的换了标签
    const first = mock.calls <= 3;
    const payload = first
      ? { tags: ['首批标签', '白色', '竖构图'], cap: '首份描述' }
      : { tags: ['二批标签', '特写'], cap: '二份描述' };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(payload) } }],
    }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

/* ---------- 造 3 张 1x1 PNG（无需 PS 造图，1 字节级最小合法 PNG） ---------- */
const PNG1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
for (const n of ['a.png', 'b.png', 'c.png']) fs.writeFileSync(path.join(LIB, n), PNG1x1);
check('造 3 张测试图', fs.readdirSync(LIB).length === 3);

/* ---------- 配置指向 mock ---------- */
const cfgView = saveAiConfig({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'test-key-1234', model: 'mock-model', concurrency: 2 });
check('配置保存后 key 只回尾号', !('apiKey' in cfgView) && cfgView.keyTail === '1234' && cfgView.configured === true, JSON.stringify(cfgView));
check('aiConfig 掩码一致', aiConfig().keyTail === '1234');

/* ---------- 首轮打标 ---------- */
check('启动首轮', tagAsync([LIB], { overwrite: false }).started === true);
let s = await waitDone();
check('首轮 3 张全部打标', s.tagged === 3 && s.failed === 0 && s.total === 3, `tagged=${s.tagged} failed=${s.failed} total=${s.total}`);
check('mock 收到 3 次调用且带 key', mock.calls === 3 && mock.auth === 'Bearer test-key-1234', `calls=${mock.calls} auth=${mock.auth}`);

const hits = queryIndex({ dirs: [LIB] }).hits;
check('索引里有标签与描述', hits.length === 3 && hits.every((h) => h.t.includes('首批标签') && h.cap === '首份描述'), JSON.stringify(hits.map((h) => [h.n, h.t, h.cap])));
check('tagsAll 过滤命中 3 张', queryIndex({ dirs: [LIB], tagsAll: ['首批标签'] }).total === 3);
check('kw 搜描述命中 3 张', queryIndex({ dirs: [LIB], kw: '首份描述' }).total === 3);

/* ---------- 增量：不打标已处理过的 ---------- */
check('启动增量', tagAsync([LIB], { overwrite: false }).started === true);
s = await waitDone();
check('增量零调用零处理', mock.calls === 3 && s.total === 0 && s.tagged === 0, `calls=${mock.calls} total=${s.total}`);

/* ---------- 覆盖重打：旧 AI 标签被摘掉 ---------- */
check('启动覆盖', tagAsync([LIB], { overwrite: true }).started === true);
s = await waitDone();
check('覆盖重新调用了 3 次', s.tagged === 3 && mock.calls === 6, `tagged=${s.tagged} calls=${mock.calls}`);
const hits2 = queryIndex({ dirs: [LIB] }).hits;
check('旧 AI 标签已摘、新标签已换', hits2.length === 3 && hits2.every((h) => h.t.includes('二批标签') && !h.t.includes('首批标签') && h.cap === '二份描述'), JSON.stringify(hits2.map((h) => h.t)));

/* ---------- 停止：处理中请求停止，当前张完成后即停（挂住接口 + 单并发保证确定性） ---------- */
saveAiConfig({ concurrency: 1 });
mock.holdNext = true;
check('启动第 4 轮（覆盖）', tagAsync([LIB], { overwrite: true }).started === true);
for (let i = 0; i < 150 && mock.holdNext; i++) await sleep(20);   // 等第 1 张进入接口并被挂住
requestStop();
mock._release();
s = await waitDone();
check('当前张完成后立即停止', !s.tagging && s.done === 1 && s.tagged === 1 && mock.calls === 7, `done=${s.done} tagged=${s.tagged} calls=${mock.calls}`);

/* ---------- 重新启动会重置停止标记，正常跑完 ---------- */
check('启动第 5 轮', tagAsync([LIB], { overwrite: true }).started === true);
s = await waitDone();
check('新一轮不受旧停止标记影响', s.tagged === 3 && mock.calls === 10, `tagged=${s.tagged} calls=${mock.calls}`);

/* ---------- 清理：临时目录出库、恢复索引元数据、AI 配置复位 ---------- */
fs.rmSync(path.dirname(LIB), { recursive: true, force: true });
buildIndex([]);
const REAL = 'D:\\美图\\鸣潮\\官图和二创(扁平视图)';
if (fs.existsSync(REAL)) buildIndex([REAL]);
server.close();

const fs2 = await import('node:fs');
fs2.unlinkSync(path.resolve('server/data/ai.json'));
fs2.unlinkSync(path.resolve('server/data/ai-tags.json'));

console.log(`\n${failed === 0 ? '全部通过' : failed + ' 项失败'}`);
if (failed) process.exitCode = 1;
