interface FeatureCandidateRun {
  sourceRevision: string;
  lotusSnapshot: string;
  runId: string;
  producerAttempt: number;
}

export function featureCandidateRun(env: NodeJS.ProcessEnv): FeatureCandidateRun;

export function readFeatureCandidate(directory: string, sourceDirectory: string, env: NodeJS.ProcessEnv): Promise<{
  executable: Uint8Array;
  identity: FeatureCandidateRun & { schemaVersion: 1; sourceTree: string; bytes: number; sha256: string };
}>;
