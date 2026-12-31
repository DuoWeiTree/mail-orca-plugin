// Orca 自带的 Bun 没有测试命令，所以自己攒一个最小的：测试登记在这里，由 unit-worker.ts 在真的后台程序里跑。
export const cases: { name: string; run: () => unknown }[] = []
export const test = (name: string, run: () => unknown): void => { cases.push({ name, run }) }
