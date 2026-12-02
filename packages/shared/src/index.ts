import type { EvidenceManifest } from "./evidence.js";

export type AssetType = "invoice" | "trade_receivable" | "real_estate" | "commodity" | "other";

export type FinancingRequest = {
  assetName: string;
  assetType: AssetType;
  requestedAmountUsd: number;
  maturityDays: number;
  debtorName: string;
  debtorCountry: string;
  description: string;
  publicEvidenceUrls: string[];
  evidenceBundleId?: string;
};

export type RiskFactor = {
  id: string;
  label: string;
  score: number;
  rationale: string;
};

export type RiskDecision = "eligible" | "review" | "rejected";

export type AgentStep = {
  agent: "Data Agent" | "Risk Agent" | "Verification Agent" | "Decision Agent";
  tool: string;
  status: "completed" | "attention" | "blocked";
  summary: string;
  outputs: Record<string, string | number | boolean>;
};

export type AgentProvenance = {
  schemaVersion: "rwa-agent-provenance/v1";
  workflowVersion: "finals-v3";
  runtimeMode: "bounded-deterministic";
  inputHash: string;
  evidenceAuthority: "content-integrity-only";
  decisionAuthority: "server-policy";
  modelAuthority: "analysis-only";
  privateKeyAccess: false;
};

export type RiskReport = {
  assetId: string;
  request: FinancingRequest;
  riskScore: number;
  decision: RiskDecision;
  confidence: number;
  factors: RiskFactor[];
  agentTrace: AgentStep[];
  provenance?: AgentProvenance;
  evidenceHash: string;
  evidenceManifest?: EvidenceManifest;
  reportHash: string;
  createdAt: string;
};

export type CasperAttestation = {
  assetId: string;
  riskScore: number;
  decision: RiskDecision;
  reportHash: string;
  evidenceHash: string;
  issuer: string;
  network: "casper-testnet" | "mock";
  method: "contract-registry" | "native-transfer-memo" | "mock";
  contractHash?: string;
  entryPoint?: string;
  transferId?: number;
  transactionHash: string;
  explorerUrl?: string;
  createdAt: string;
};

export type FinancingGateResult = {
  status: RiskDecision;
  maxAdvanceRate: number;
  requiredReview: string[];
  explanation: string;
};

export function decideFinancingGate(score: number): FinancingGateResult {
  if (score >= 76) {
    return {
      status: "eligible",
      maxAdvanceRate: 0.75,
      requiredReview: [],
      explanation: "Risk credential is strong enough for automated pool eligibility."
    };
  }

  if (score >= 51) {
    return {
      status: "review",
      maxAdvanceRate: 0.45,
      requiredReview: ["manual-underwriter-review", "debtor-verification"],
      explanation: "Risk credential is usable, but the financing request needs human review."
    };
  }

  return {
    status: "rejected",
    maxAdvanceRate: 0,
    requiredReview: ["risk-remediation", "new-evidence-required"],
    explanation: "Risk credential is below the financing pool threshold."
  };
}

export * from "./execution.js";
export * from "./benchmark.js";
export * from "./finalsEvidence.js";
export * from "./evidence.js";
export * from "./monitoring.js";
