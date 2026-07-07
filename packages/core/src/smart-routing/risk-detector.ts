import { RiskAnalysis, SmartRisk } from "./types";

interface RiskRule {
  risk: SmartRisk;
  score: number;
  reason: string;
  patterns: RegExp[];
}

const RISK_RULES: RiskRule[] = [
  {
    risk: "high",
    score: 5,
    reason: "repo_context_patch_generation",
    patterns: [
      /\bresolve\s+this\s+repository\s+issue\b/i,
      /\bpatch-oriented\s+answer\b/i,
      /\bRepository:\s+[\w.-]+\/[\w.-]+/i,
      /\bPull request\s*\/\s*instance number\b/i,
      /\blikely files\/functions to inspect\b/i,
    ],
  },
  {
    risk: "high",
    score: 5,
    reason: "auth_security_surface",
    patterns: [
      /\bauth(entication|orization)?\b/i,
      /\boauth\b/i,
      /\bjwt\b/i,
      /\bsession\b/i,
      /\bcookie\b/i,
      /\bpermission(s)?\b/i,
      /\brbac\b/i,
      /\baccess\s+control\b/i,
      /\/auth\//i,
      /middleware\/auth/i,
    ],
  },
  {
    risk: "high",
    score: 5,
    reason: "payment_or_billing_surface",
    patterns: [
      /\bpayment(s)?\b/i,
      /\bstripe\b/i,
      /\bbilling\b/i,
      /\binvoice(s)?\b/i,
      /\bcheckout\b/i,
      /\bsubscription(s)?\b/i,
      /\brefund(s)?\b/i,
    ],
  },
  {
    risk: "high",
    score: 5,
    reason: "security_vulnerability_surface",
    patterns: [
      /\bsecurity\b/i,
      /\bvulnerabilit(y|ies)\b/i,
      /\bxss\b/i,
      /\bcsrf\b/i,
      /\binjection\b/i,
      /\bsqli\b/i,
      /\bssrf\b/i,
      /\bcve-\d{4}-\d+/i,
      /\bsanitize\b/i,
      /\bescape\b.*\bhtml\b/i,
      /\bsecret(s)?\b/i,
    ],
  },
  {
    risk: "high",
    score: 5,
    reason: "database_migration_or_schema",
    patterns: [
      /\bmigration(s)?\b/i,
      /\bschema\b/i,
      /\bdatabase\b/i,
      /\bsql\b/i,
      /\bddl\b/i,
      /\balter\s+table\b/i,
      /\bdrop\s+table\b/i,
      /\bprisma\b/i,
      /\bknex\b/i,
      /\bsequelize\b/i,
      /migrations?\//i,
    ],
  },
  {
    risk: "high",
    score: 5,
    reason: "infra_or_production_deployment",
    patterns: [
      /\binfra(structure)?\b/i,
      /\bdeploy(ment)?\b/i,
      /\bproduction\b/i,
      /\bkubernetes\b/i,
      /\bk8s\b/i,
      /\bterraform\b/i,
      /\bhelm\b/i,
      /\bdockerfile\b/i,
      /\bci\/cd\b/i,
      /\.github\/workflows\//i,
      /\bincident\b/i,
    ],
  },
  {
    risk: "medium",
    score: 3,
    reason: "public_api_contract",
    patterns: [
      /\bapi\s+(change|changes|contract|endpoint)\b/i,
      /\bpublic\s+(api|interface|contract)\b/i,
      /\bbreaking\s+change\b/i,
      /\bbackward(s)?\s+compat/i,
      /\bopenapi\b/i,
      /\bswagger\b/i,
      /routes?\//i,
    ],
  },
  {
    risk: "medium",
    score: 3,
    reason: "multi_file_or_shared_refactor",
    patterns: [
      /\bmulti-?file\b/i,
      /\brefactor\b/i,
      /\bshared\b.*\b(module|library|package|util)\b/i,
      /\bcore\b.*\b(change|logic|module)\b/i,
      /\bdependency\s+upgrade\b/i,
      /\bupgrade\b.*\bdependency\b/i,
    ],
  },
  {
    risk: "medium",
    score: 3,
    reason: "data_model_or_validation_change",
    patterns: [
      /\bvalidation\b/i,
      /\bserializer\b/i,
      /\bdeserializer\b/i,
      /\bdata\s+model\b/i,
      /\bentity\b/i,
      /\bdto\b/i,
      /\bzod\b/i,
      /\byup\b/i,
    ],
  },
  {
    risk: "low",
    score: -2,
    reason: "documentation_or_copy",
    patterns: [
      /\bdocs?\b/i,
      /\bdocumentation\b/i,
      /\breadme\b/i,
      /\bcopy\s+change\b/i,
      /\.md\b/i,
    ],
  },
  {
    risk: "low",
    score: -2,
    reason: "formatting_or_style_only",
    patterns: [
      /\bformatting\b/i,
      /\bprettier\b/i,
      /\bstyling\b/i,
      /\bcss\b/i,
      /\bsmall\s+ui\b/i,
      /\btext\s+only\b/i,
    ],
  },
  {
    risk: "low",
    score: -1,
    reason: "test_only_surface",
    patterns: [
      /\btest(s)?\s+only\b/i,
      /\.test\./i,
      /\.spec\./i,
      /__tests__\//i,
    ],
  },
];

export function detectRisk(text: string): RiskAnalysis {
  const normalizedText = text || "";
  const matchedReasons: string[] = [];
  let highScore = 0;
  let mediumScore = 0;
  let lowScore = 0;

  for (const rule of RISK_RULES) {
    if (!rule.patterns.some((pattern) => pattern.test(normalizedText))) {
      continue;
    }

    matchedReasons.push(rule.reason);
    if (rule.risk === "high") {
      highScore += rule.score;
    } else if (rule.risk === "medium") {
      mediumScore += rule.score;
    } else {
      lowScore += Math.abs(rule.score);
    }
  }

  const totalRiskScore = highScore + mediumScore - lowScore;

  if (highScore >= 5 || totalRiskScore >= 5) {
    return {
      risk: "high",
      reasons: unique(matchedReasons.length ? matchedReasons : ["high_risk_score"]),
    };
  }

  if (mediumScore >= 3 || totalRiskScore >= 3) {
    return {
      risk: "medium",
      reasons: unique(matchedReasons.length ? matchedReasons : ["medium_risk_score"]),
    };
  }

  return {
    risk: "low",
    reasons: unique(
      matchedReasons.length ? matchedReasons : ["default_low_risk"]
    ),
  };
}

function unique<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}
