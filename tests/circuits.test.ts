/**
 * @jest-environment node
 */

import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { wasm: wasmTester } = require('circom_tester');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { buildPoseidon } = require('circomlibjs');

const BN254_PRIME =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const MERKLE_DEPTH = 16;

interface WasmTesterInstance {
  F: {
    e: (val: bigint | number | string) => unknown;
    toObject: (val: unknown) => bigint;
    add: (a: unknown, b: unknown) => unknown;
  };
  calculateWitness: (
    input: Record<string, bigint | number | string | Array<bigint | number | string>>,
    sanityCheck?: boolean
  ) => Promise<unknown[]>;
  checkConstraints: (witness: unknown[]) => Promise<void>;
  assertOut: (witness: unknown[], expectedOut: Record<string, bigint | number | string>) => Promise<void>;
  release: () => Promise<void>;
}

type PoseidonFn = ((inputs: Array<bigint | number>) => Uint8Array) & {
  F: {
    toObject: (val: Uint8Array) => bigint;
  };
};

describe('Circom Circuit Constraints', () => {
  let poseidon: PoseidonFn;

  const hash1 = (a: bigint): bigint => poseidon.F.toObject(poseidon([a]));
  const hash2 = (a: bigint, b: bigint): bigint => poseidon.F.toObject(poseidon([a, b]));

  const buildMerkleProof = (
    secret: bigint,
    pathElements: bigint[],
    pathIndices: number[]
  ): { commitment: bigint; root: bigint } => {
    const commitment = hash1(secret);
    let current = commitment;
    for (let i = 0; i < MERKLE_DEPTH; i++) {
      if (pathIndices[i] === 0) {
        current = hash2(current, pathElements[i]);
      } else {
        current = hash2(pathElements[i], current);
      }
    }
    return { commitment, root: current };
  };

  beforeAll(async () => {
    poseidon = await buildPoseidon('bn128');
  }, 60000);

  describe('NullifierHasher (circuits/nullifier.circom)', () => {
    let circuit: WasmTesterInstance;

    beforeAll(async () => {
      const circuitPath = path.resolve(__dirname, '../circuits/nullifier.circom');
      circuit = await wasmTester(circuitPath);
    }, 60000);

    it('computes the exact Poseidon(secret, appId) nullifierHash and satisfies constraints', async () => {
      const secret = 12345678901234567890n;
      const appId = 42n;
      const expectedNullifier = hash2(secret, appId);

      const witness = await circuit.calculateWitness({ secret, appId }, true);
      await circuit.checkConstraints(witness);
      await circuit.assertOut(witness, { nullifierHash: expectedNullifier });
    });

    it('handles zero boundary inputs (0, 0) and asymmetric zero inputs', async () => {
      const witnessZero = await circuit.calculateWitness({ secret: 0n, appId: 0n }, true);
      await circuit.checkConstraints(witnessZero);
      await circuit.assertOut(witnessZero, { nullifierHash: hash2(0n, 0n) });

      const witnessLeftZero = await circuit.calculateWitness({ secret: 0n, appId: 99n }, true);
      const witnessRightZero = await circuit.calculateWitness({ secret: 99n, appId: 0n }, true);
      await circuit.checkConstraints(witnessLeftZero);
      await circuit.checkConstraints(witnessRightZero);

      const outLeftZero = circuit.F.toObject(witnessLeftZero[1]);
      const outRightZero = circuit.F.toObject(witnessRightZero[1]);
      expect(outLeftZero).toBe(hash2(0n, 99n));
      expect(outRightZero).toBe(hash2(99n, 0n));
      expect(outLeftZero).not.toBe(outRightZero);
    });

    it('handles maximum BN254 field element boundary (p - 1)', async () => {
      const maxField = BN254_PRIME - 1n;
      const expectedNullifier = hash2(maxField, maxField);

      const witness = await circuit.calculateWitness(
        { secret: maxField, appId: maxField },
        true
      );
      await circuit.checkConstraints(witness);
      await circuit.assertOut(witness, { nullifierHash: expectedNullifier });
    });

    it('produces distinct nullifiers for different appIds and different secrets', async () => {
      const w1 = await circuit.calculateWitness({ secret: 111n, appId: 1n }, true);
      const w2 = await circuit.calculateWitness({ secret: 111n, appId: 2n }, true);
      const w3 = await circuit.calculateWitness({ secret: 222n, appId: 1n }, true);

      const out1 = circuit.F.toObject(w1[1]);
      const out2 = circuit.F.toObject(w2[1]);
      const out3 = circuit.F.toObject(w3[1]);

      expect(out1).not.toBe(out2);
      expect(out1).not.toBe(out3);
      expect(out2).not.toBe(out3);
    });

    it('rejects tampered nullifierHash output in witness', async () => {
      const witness = await circuit.calculateWitness({ secret: 777n, appId: 888n }, true);
      const tampered = [...witness];
      // witness[1] is the public output nullifierHash
      tampered[1] = circuit.F.add(tampered[1], circuit.F.e(1n));

      await expect(circuit.checkConstraints(tampered)).rejects.toThrow();
    });

    it('rejects tampered secret or appId in witness with fixed nullifierHash', async () => {
      const witness = await circuit.calculateWitness({ secret: 777n, appId: 888n }, true);

      const tamperedAppId = [...witness];
      // witness[2] is public input appId
      tamperedAppId[2] = circuit.F.e(889n);
      await expect(circuit.checkConstraints(tamperedAppId)).rejects.toThrow();

      const tamperedSecret = [...witness];
      // witness[3] is private input secret
      tamperedSecret[3] = circuit.F.e(778n);
      await expect(circuit.checkConstraints(tamperedSecret)).rejects.toThrow();
    });

    it('rejects missing required input signals', async () => {
      await expect(circuit.calculateWitness({ secret: 123n }, true)).rejects.toThrow();
      await expect(circuit.calculateWitness({ appId: 123n }, true)).rejects.toThrow();
    });
  });

  describe('MerkleVerifier (circuits/merkle.circom)', () => {
    let circuit: WasmTesterInstance;

    beforeAll(async () => {
      const circuitPath = path.resolve(__dirname, '../circuits/merkle.circom');
      circuit = await wasmTester(circuitPath);
    }, 120000);

    it('verifies a valid Merkle membership proof with all-left path (index 0)', async () => {
      const secret = 987654321n;
      const pathElements = Array.from({ length: MERKLE_DEPTH }, (_, i) => BigInt(i + 100));
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, () => 0);
      const { root } = buildMerkleProof(secret, pathElements, pathIndices);
      const nullifierHash = hash2(secret, 1n);

      const witness = await circuit.calculateWitness(
        { root, nullifierHash, secret, pathElements, pathIndices },
        true
      );
      await circuit.checkConstraints(witness);
    });

    it('verifies a valid Merkle membership proof with all-right path (index 2^16 - 1)', async () => {
      const secret = 555555555n;
      const pathElements = Array.from({ length: MERKLE_DEPTH }, (_, i) => BigInt(i * 31 + 7));
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, () => 1);
      const { root } = buildMerkleProof(secret, pathElements, pathIndices);
      const nullifierHash = hash2(secret, 2n);

      const witness = await circuit.calculateWitness(
        { root, nullifierHash, secret, pathElements, pathIndices },
        true
      );
      await circuit.checkConstraints(witness);
    });

    it('verifies a valid Merkle membership proof with mixed left/right path', async () => {
      const secret = 4242424242n;
      const pathElements = Array.from({ length: MERKLE_DEPTH }, (_, i) => BigInt(i * 1000 + 13));
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, (_, i) => (i % 2 === 0 ? 1 : 0));
      const { root } = buildMerkleProof(secret, pathElements, pathIndices);
      const nullifierHash = hash2(secret, 99n);

      const witness = await circuit.calculateWitness(
        { root, nullifierHash, secret, pathElements, pathIndices },
        true
      );
      await circuit.checkConstraints(witness);
    });

    it('handles boundary secret values (0 and p - 1) with valid Merkle paths', async () => {
      const pathElements = Array.from({ length: MERKLE_DEPTH }, () => 0n);
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, (_, i) => i % 2);

      for (const secret of [0n, BN254_PRIME - 1n]) {
        const { root } = buildMerkleProof(secret, pathElements, pathIndices);
        const witness = await circuit.calculateWitness(
          { root, nullifierHash: 1n, secret, pathElements, pathIndices },
          true
        );
        await circuit.checkConstraints(witness);
      }
    });

    it('rejects a mismatched public root', async () => {
      const secret = 12345n;
      const pathElements = Array.from({ length: MERKLE_DEPTH }, (_, i) => BigInt(i + 1));
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, () => 0);
      const { root } = buildMerkleProof(secret, pathElements, pathIndices);

      const invalidRoot = (root + 1n) % BN254_PRIME;
      await expect(
        circuit.calculateWitness(
          { root: invalidRoot, nullifierHash: 1n, secret, pathElements, pathIndices },
          true
        )
      ).rejects.toThrow();
    });

    it('rejects an incorrect secret for a valid Merkle root', async () => {
      const secret = 12345n;
      const pathElements = Array.from({ length: MERKLE_DEPTH }, (_, i) => BigInt(i + 1));
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, () => 0);
      const { root } = buildMerkleProof(secret, pathElements, pathIndices);

      await expect(
        circuit.calculateWitness(
          { root, nullifierHash: 1n, secret: secret + 1n, pathElements, pathIndices },
          true
        )
      ).rejects.toThrow();
    });

    it('rejects a tampered sibling in pathElements at bottom, middle, or top level', async () => {
      const secret = 99999n;
      const pathElements = Array.from({ length: MERKLE_DEPTH }, (_, i) => BigInt(i + 50));
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, (_, i) => i % 2);
      const { root } = buildMerkleProof(secret, pathElements, pathIndices);

      for (const level of [0, 8, MERKLE_DEPTH - 1]) {
        const badPath = [...pathElements];
        badPath[level] = badPath[level] + 1n;

        await expect(
          circuit.calculateWitness(
            { root, nullifierHash: 1n, secret, pathElements: badPath, pathIndices },
            true
          )
        ).rejects.toThrow();
      }
    });

    it('rejects a flipped pathIndex bit', async () => {
      const secret = 77777n;
      const pathElements = Array.from({ length: MERKLE_DEPTH }, (_, i) => BigInt(i + 10));
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, () => 0);
      const { root } = buildMerkleProof(secret, pathElements, pathIndices);

      const flippedIndices = [...pathIndices];
      flippedIndices[5] = 1;

      await expect(
        circuit.calculateWitness(
          { root, nullifierHash: 1n, secret, pathElements, pathIndices: flippedIndices },
          true
        )
      ).rejects.toThrow();
    });

    it('rejects witness tampering when public root signal is modified post-computation', async () => {
      const secret = 314159n;
      const pathElements = Array.from({ length: MERKLE_DEPTH }, (_, i) => BigInt(i + 2));
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, () => 0);
      const { root } = buildMerkleProof(secret, pathElements, pathIndices);

      const witness = await circuit.calculateWitness(
        { root, nullifierHash: 1n, secret, pathElements, pathIndices },
        true
      );
      await circuit.checkConstraints(witness);

      const tampered = [...witness];
      // witness[1] is the first public input signal: root
      tampered[1] = circuit.F.add(tampered[1], circuit.F.e(1n));
      await expect(circuit.checkConstraints(tampered)).rejects.toThrow();
    });

    it('rejects non-binary pathIndices values', async () => {
      const secret = 12345n;
      const pathElements = Array.from({ length: MERKLE_DEPTH }, (_, i) => BigInt(i + 1));
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, () => 0);
      const { root } = buildMerkleProof(secret, pathElements, pathIndices);

      const nonBinaryIndices = [...pathIndices];
      nonBinaryIndices[0] = 2;

      await expect(
        circuit.calculateWitness(
          { root, nullifierHash: 1n, secret, pathElements, pathIndices: nonBinaryIndices },
          true
        )
      ).rejects.toThrow();
    });

    it('rejects malformed path array lengths', async () => {
      const secret = 12345n;
      const shortElements = Array.from({ length: MERKLE_DEPTH - 1 }, () => 0n);
      const pathIndices = Array.from({ length: MERKLE_DEPTH }, () => 0);

      await expect(
        circuit.calculateWitness(
          { root: 0n, nullifierHash: 1n, secret, pathElements: shortElements, pathIndices },
          true
        )
      ).rejects.toThrow();
    });
  });
});
