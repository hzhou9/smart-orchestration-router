# smart_routing.md

# Smart Routing for Coding Agents
Version: v0.1

## 1. Background

目前 Claude/GPT 等顶级模型在 Coding Agent 场景下效果优秀，但成本较高。

对于大量 Agent Workflow 而言：

- 并非所有步骤都需要使用顶级模型
- 大量 Token 消耗发生在执行阶段（Implementation、Fix、Test）
- 真正需要强推理能力的通常是：
  - 需求理解
  - 架构规划
  - 高风险决策
  - 最终 Review

目标：

> 在尽量保持 Claude/GPT 级别最终效果的前提下，降低 50%~80% 的模型成本。

---

# 2. 产品定位

不是：

- Model Router
- API Proxy
- Fallback Gateway

而是：

> Agent Workflow Routing Engine

即：

```text
Coding Agent
      ↓
Smart Routing Layer
      ↓
Claude / GPT / GLM / DeepSeek
```

通过任务阶段识别、风险识别、状态跟踪，实现模型智能分配。

---

# 3. 设计目标

## 功能目标

- OpenAI Compatible API
- 无需修改主流 Agent
- 支持多模型统一调度
- 自动升级（Escalation）
- 自动降级（Cost Optimization）
- Session级状态管理

## 非目标

- 不实现完整 Coding Agent
- 不替代 Cursor/Codex/Claude Code
- 不负责 Tool Calling

仅负责：

```text
Routing
State Tracking
Model Selection
Cost Optimization
```

---

# 4. 整体架构

```text
                    ┌──────────────┐
                    │ Coding Agent │
                    └──────┬───────┘
                           │
                           ▼
                 ┌──────────────────┐
                 │ OpenAI API Layer │
                 └────────┬─────────┘
                          │
                          ▼
                 ┌──────────────────┐
                 │ Session Manager  │
                 └────────┬─────────┘
                          │
                          ▼
                 ┌──────────────────┐
                 │ Task Analyzer    │
                 └────────┬─────────┘
                          │
                          ▼
                 ┌──────────────────┐
                 │ State Machine    │
                 └────────┬─────────┘
                          │
                          ▼
                 ┌──────────────────┐
                 │ Policy Engine    │
                 └────────┬─────────┘
                          │
        ┌─────────────────┼─────────────────┐
        ▼                 ▼                 ▼
    Claude/GPT          GLM             DeepSeek
```

---

# 5. State Machine

## Agent Workflow State

```text
INTENT
PLAN
IMPLEMENT
VERIFY
FIX
REVIEW
DONE
```

### INTENT

目标：

```text
理解需求
明确任务
```

典型 Prompt：

```text
Help me understand...
Design a solution...
```

推荐模型：

```text
Claude
GPT
```

---

### PLAN

目标：

```text
架构设计
任务拆解
实施方案
```

推荐模型：

```text
Claude
GPT
```

---

### IMPLEMENT

目标：

```text
编写代码
修改代码
生成文件
```

推荐模型：

```text
GLM
DeepSeek-R1
Qwen
```

---

### VERIFY

目标：

```text
测试
Lint
TypeCheck
Build
```

推荐模型：

```text
DeepSeek
```

---

### FIX

目标：

```text
修复Bug
解决错误
处理失败测试
```

推荐模型：

```text
DeepSeek
GLM
```

升级条件：

```text
重复失败
高风险模块
```

---

### REVIEW

目标：

```text
PR Review
Architecture Review
Security Review
```

推荐模型：

```text
Claude
GPT
```

---

# 6. 模型分层

## Level 3

高价值决策模型

```text
Claude
GPT
```

负责：

```text
Intent
Plan
Review
High Risk Fix
```

---

## Level 2

执行模型

```text
GLM
Qwen
```

负责：

```text
Implement
Refactor
Debug
```

---

## Level 1

低成本模型

```text
DeepSeek
```

负责：

```text
Verify
Summarize
Test Generation
Simple Fix
```

---

# 7. 风险分类

## High Risk

```text
Auth
Payment
Security
Database Migration
Infrastructure
Production Incident
```

策略：

```text
直接升级 Claude/GPT
```

---

## Medium Risk

```text
Multi-file Refactor
API Changes
Schema Changes
```

策略：

```text
GLM
+
Claude Review
```

---

## Low Risk

```text
UI
Test
Documentation
Formatting
```

策略：

```text
DeepSeek
```

---

# 8. Session Tracking

核心思想：

> Routing 基于 Session，而不是单个 Request

### Session State

```json
{
  "task_id": "...",
  "stage": "FIX",
  "attempt_count": 2,
  "same_error_count": 1,
  "risk": "medium",
  "models_used": [
    "deepseek",
    "glm"
  ]
}
```

---

# 9. Escalation Strategy

## 普通流程

```text
IMPLEMENT
    ↓
VERIFY
    ↓
PASS
    ↓
REVIEW
```

---

## 出错流程

```text
IMPLEMENT
    ↓
VERIFY FAILED
    ↓
FIX (DeepSeek)
    ↓
FAILED
    ↓
FIX (GLM)
    ↓
FAILED
    ↓
Claude Diagnose
    ↓
GLM Implement
    ↓
Claude Review
```

---

# 10. 升级规则

## Retry Rule

```text
retry >= 2
```

升级：

```text
DeepSeek -> GLM
GLM -> Claude
```

---

## Same Error Rule

同一个错误连续出现：

```text
same_error_count >= 2
```

升级：

```text
Claude
```

---

## High Risk Rule

涉及：

```text
auth
payment
security
db
infra
```

直接：

```text
Claude
```

---

# 11. Routing Policy Example

## Cheap

目标：

```text
最低成本
```

策略：

```text
90% DeepSeek
10% Claude
```

---

## Balanced

目标：

```text
成本与质量平衡
```

策略：

```text
Plan -> Claude
Implement -> GLM
Verify -> DeepSeek
Review -> Claude
```

---

## Premium

目标：

```text
最佳质量
```

策略：

```text
Plan -> Claude
Implement -> Claude
Review -> Claude
```

---

# 12. API Design

客户端保持 OpenAI Compatible

请求：

```json
{
  "model": "smart-coding-balanced",
  "messages": [...]
}
```

内部自动路由：

```text
Claude
GLM
DeepSeek
```

对 Agent 完全透明。

---

# 13. MVP 实现路线

Phase 1

- OpenAI Compatible Gateway
- Session Store
- Rule Engine
- 基础 Routing

Phase 2

- Risk Detector
- Escalation Engine
- Dashboard

Phase 3

- Routing Analytics
- Success Rate Tracking
- Cost Optimization

Phase 4

- 自训练 Router Model
- Repo-specific Routing
- 企业级策略定制

---

# 14. 成功指标

核心指标：

```text
Token Cost Reduction
Task Success Rate
Retry Rate
Escalation Rate
Latency
```

目标：

```text
成本下降：50%+
成功率下降：<5%
```

---

# 核心理念

不是：

"为每个请求选择最便宜模型"

而是：

"让昂贵模型只出现在最有价值的决策节点。"

Claude/GPT：
负责思考与审查

GLM：
负责执行

DeepSeek：
负责验证与低风险任务

Smart Routing：
负责在成本与质量之间动态平衡