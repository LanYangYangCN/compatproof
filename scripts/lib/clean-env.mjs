// 在「测试里再跑测试」时，必须清掉这些环境变量。
//
// 实测：`node --test` 给每个测试文件设了 NODE_TEST_CONTEXT 等变量，
// 测试文件里再 spawn 一个 `node --test`，子进程会继承父进程的测试上下文，
// 于是它按「测试子进程」的模式跑 —— 不打印 TAP，退出码还是 0。
// 症状是「变异全都没被抓住」和「命令输出为空」，而单独手跑同一条命令完全正常。
// 这类 bug 只在「测试里 spawn 测试运行器」时出现，所以集中在这里处理一次。

const STRIP = ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'NODE_V8_COVERAGE', 'NODE_TEST_REPORTER'];

export function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const k of STRIP) delete env[k];
  return env;
}
