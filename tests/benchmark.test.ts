import {
  estimateConstraintCount,
  measureProofGeneration,
  runBenchmarkSuite,
  formatBenchmarkDashboard,
} from '../src/benchmark/circuitBenchmark';

describe('Circuit Proof Generation Benchmarking Suite', () => {
  test('estimateConstraintCount scales linearly with Merkle depth', () => {
    const depth0 = estimateConstraintCount(0);
    const depth4 = estimateConstraintCount(4);
    const depth8 = estimateConstraintCount(8);

    expect(depth0).toBe(256);
    expect(depth4).toBe(256 + 4 * 240);
    expect(depth8 - depth4).toBe(depth4 - depth0);
  });

  test('measureProofGeneration measures CPU and WASM backends accurately', async () => {
    const cpuResult = await measureProofGeneration({
      circuitName: 'zk-auth-v1',
      backend: 'cpu',
      merkleDepth: 4,
      iterations: 3,
    });

    expect(cpuResult.circuitName).toBe('zk-auth-v1');
    expect(cpuResult.backend).toBe('cpu');
    expect(cpuResult.constraintCount).toBe(1216);
    expect(cpuResult.iterations).toBe(3);
    expect(cpuResult.avgTimeMs).toBeGreaterThan(0);
    expect(cpuResult.minTimeMs).toBeLessThanOrEqual(cpuResult.avgTimeMs);
    expect(cpuResult.maxTimeMs).toBeGreaterThanOrEqual(cpuResult.avgTimeMs);
    expect(cpuResult.throughputPerSec).toBeGreaterThan(0);

    const wasmResult = await measureProofGeneration({
      circuitName: 'zk-auth-v1',
      backend: 'wasm',
      merkleDepth: 4,
      iterations: 3,
    });

    expect(wasmResult.backend).toBe('wasm');
    expect(wasmResult.constraintCount).toBe(1216);
  });

  test('runBenchmarkSuite compares CPU vs WASM and formats dashboard', async () => {
    const summary = await runBenchmarkSuite([
      { circuitName: 'zk-auth-v1', backend: 'cpu', merkleDepth: 4, iterations: 2 },
      { circuitName: 'zk-auth-v1', backend: 'wasm', merkleDepth: 4, iterations: 2 },
    ]);

    expect(summary.results).toHaveLength(2);
    expect(summary.cpuVsWasmRatio).not.toBeNull();
    expect(typeof summary.timestamp).toBe('string');

    const dashboard = formatBenchmarkDashboard(summary);
    expect(dashboard).toContain('ZK-Auth Circuit Proof Generation Benchmark Dashboard');
    expect(dashboard).toContain('| zk-auth-v1 | CPU |');
    expect(dashboard).toContain('| zk-auth-v1 | WASM |');
    expect(dashboard).toContain('CPU / WASM Speed Ratio:');
  });
});
