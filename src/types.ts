import type { HonestyDepth, ProofClass, ProofState } from "./config.js";

export interface EvidencePointer {
  type?: string;
  value?: string;
  path?: string;
  url?: string;
  command?: string;
  query?: string;
  expected_sha?: string;
  expected_status?: number;
  expected_count?: number;
  /** Where a release marker keeps its commit, such as git.commit.id. */
  field?: string;
  /** The GitHub PR or commit that has to be part of what's running. */
  change?: string;
}

export interface ProofDetails {
  class?: string;
  reason?: string;
  evidence?: EvidencePointer[] | EvidencePointer;
}

export interface ProofBlock {
  id?: string | number;
  status?: string;
  proof_state?: string;
  expected_sha?: string;
  expected_status?: number;
  expected_count?: number;
  reason?: string;
  proof?: ProofDetails;
}

export interface CheckContext {
  filePath?: string;
  baseDir: string;
  /** Evidence outside this folder is refused. Set for PR bodies, which anyone may write. */
  rootDir?: string;
  github: boolean;
  network: boolean;
  allowExec: boolean;
}

export interface VerifierPass {
  ok: true;
  className: ProofClass;
  depth: HonestyDepth;
  message: string;
}

export interface VerifierFail {
  ok: false;
  className?: ProofClass;
  message: string;
}

export type VerifierResult = VerifierPass | VerifierFail;

export interface ProofCheckPass {
  ok: true;
  id: string;
  proofState: ProofState;
  className: ProofClass;
  depth: HonestyDepth;
  message: string;
}

export interface ProofCheckFail {
  ok: false;
  id: string;
  message: string;
}

export type ProofCheckResult = ProofCheckPass | ProofCheckFail;
