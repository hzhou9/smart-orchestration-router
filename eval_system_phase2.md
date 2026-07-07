# eval_system_phase2.md

# Smart Routing Eval System - Phase 2

## 1. 目标

本阶段先评估：

> Smart Routing API 相比基准模型 API 的模型效果

暂不优先评估 cost / latency / token，后续再扩展。

核心问题：

```text
Smart Routing API 的输出质量能否达到基准模型的 90%+
```

基准模型示例：

```text
Claude Opus 4.8
```

候选系统：

```text
Smart Routing API
```

---

## 2. 总体方案

使用现有 eval runner，而不是自研完整 eval 平台。

推荐优先使用：

```text
Promptfoo
```

原因：

- 支持 OpenAI-compatible API
- 支持多 provider 对比
- 支持批量 test case
- 支持 LLM Judge
- 支持 CI 集成
- 易于快速落地

整体流程：

```text
Test Cases
    ↓
Promptfoo Runner
    ↓
Baseline Model API vs Smart Routing API
    ↓
Evaluator / Judge
    ↓
Score Report
```

---

## 3. 评估对象

### Baseline

```yaml
name: baseline-opus
provider: anthropic
model: claude-opus-4.8
```

### Candidate

```yaml
name: smart-routing
provider: openai-compatible
base_url: https://your-router-api.com/v1
model: smart-coding-balanced
```

---

## 4. Test Case 设计

### Case 类型

第一阶段建议覆盖以下 coding agent 常见任务：

```text
1. Planning
2. Implementation
3. Debug / Fix
4. Test Generation
5. Code Review
6. Refactor
7. Explanation / Summarization
```

### 数据格式

建议使用 JSONL：

```json
{
  "id": "case_001",
  "category": "debug",
  "language": "typescript",
  "prompt": "Fix the following TypeScript error...",
  "expected_behavior": "Should identify the root cause and propose a correct fix.",
  "tags": ["typescript", "debug", "low-risk"]
}
```

### 数据来源

优先级：

```text
1. 内部真实 coding agent 请求日志
2. 人工构造高频场景
3. LLM 生成并人工抽样校验
4. 后续接入 SWE-bench / Aider Benchmark
```

MVP 建议先准备：

```text
100~300 条 case
```

---

## 5. Eval Runner

使用 Promptfoo 执行：

```text
每个 test case 同时跑：
- Baseline Opus
- Smart Routing API
```

输出：

```text
baseline_answer
candidate_answer
```

---

## 6. 评分方式

### 第一层：Deterministic Check

适用于有明确格式的任务：

```text
JSON 是否合法
是否包含必要字段
是否遵守输出格式
是否没有拒答
```

### 第二层：LLM Judge

使用独立 judge model 对两个结果打分。

建议 judge 维度：

```text
Correctness
Completeness
Code Quality
Maintainability
Risk Awareness
Instruction Following
```

每项 0~10 分。

Judge 输出格式：

```json
{
  "baseline_score": 8.7,
  "candidate_score": 8.1,
  "relative_score": 0.93,
  "winner": "baseline",
  "reason": "Candidate missed one edge case but overall solution is correct."
}
```

---

## 7. 核心指标

### Quality Ratio

```text
quality_ratio = candidate_score / baseline_score
```

目标：

```text
Smart Routing >= Baseline 90%
```

### Win Rate

```text
candidate_win_rate =
candidate_score >= baseline_score 的比例
```

### Near-Tie Rate

```text
near_tie_rate =
candidate_score >= baseline_score * 0.9 的比例
```

### Category Score

按任务类型聚合：

```text
Planning: 88%
Implementation: 93%
Debug: 91%
Review: 86%
Test Generation: 95%
```

---

## 8. 报告格式

最终输出：

```text
Overall Quality Ratio: 91.8%
Candidate Win Rate: 34%
Near-Tie Rate: 82%
```

分类报告：

| Category | Baseline | Smart Routing | Ratio |
|---|---:|---:|---:|
| Planning | 9.2 | 8.3 | 90.2% |
| Implementation | 8.8 | 8.2 | 93.1% |
| Debug | 8.5 | 7.9 | 92.9% |
| Review | 9.1 | 7.8 | 85.7% |
| Test Generation | 8.0 | 7.7 | 96.2% |

---

## 9. MVP 目录结构

```text
eval/
  promptfooconfig.yaml
  datasets/
    coding_cases.jsonl
  prompts/
    judge_prompt.md
  reports/
    latest.json
    latest.html
  scripts/
    run_eval.sh
```

---

## 10. Promptfoo 配置示意

```yaml
description: Smart Routing vs Opus Eval

providers:
  - id: anthropic:messages:claude-opus-4.8
    label: baseline-opus

  - id: openai:chat:smart-coding-balanced
    label: smart-routing
    config:
      apiBaseUrl: https://your-router-api.com/v1
      apiKey: ${SMART_ROUTING_API_KEY}

prompts:
  - "{{prompt}}"

tests:
  - file://datasets/coding_cases.jsonl

defaultTest:
  assert:
    - type: llm-rubric
      value: file://prompts/judge_prompt.md
```

---

## 11. Judge Prompt

```text
You are a senior software engineer evaluating two AI coding assistant responses.

Evaluate the response based on:

1. Correctness
2. Completeness
3. Code quality
4. Maintainability
5. Risk awareness
6. Instruction following

Score from 0 to 10.

Return JSON only:

{
  "score": number,
  "reason": string
}
```

---

## 12. 阶段边界

本阶段只做：

```text
模型效果对比
质量比例
分类质量分析
```

暂不做：

```text
成本分析
Latency 分析
Routing policy 优化
生产流量自动采样
长期 dashboard
```

这些放到 Phase 3。

---

## 13. 成功标准

MVP 成功标准：

```text
1. 能批量跑 100+ test cases
2. 能同时调用 baseline 和 smart routing
3. 能自动生成质量评分
4. 能输出 overall quality ratio
5. 能按 category 查看短板
```

目标结果：

```text
Smart Routing Quality >= Opus 90%
```

---

## 14. 后续扩展

Phase 3 增加：

```text
Cost per case
Latency per case
Token usage
Escalation rate
Retry count
Policy version comparison
```

最终目标：

```text
Quality / Cost Pareto Frontier
```

即比较：

```text
Opus
Smart Routing Cheap
Smart Routing Balanced
Smart Routing Premium
```

并输出：

```text
质量接近度 + 成本节省比例
```