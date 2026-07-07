#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

dataset_paths=()
for ((i = 1; i <= $#; i++)); do
  if [[ "${!i}" == "--dataset" ]]; then
    next_index=$((i + 1))
    if [[ ${next_index} -le $# ]]; then
      dataset_paths+=("${!next_index}")
    fi
  fi
done

if [[ ${#dataset_paths[@]} -eq 0 ]]; then
  dataset_paths=("${ROOT_DIR}/eval/datasets/coding_cases.jsonl")
fi

for dataset_path in "${dataset_paths[@]}"; do
  if [[ ! -f "${dataset_path}" ]]; then
    echo "Missing dataset: ${dataset_path}"
    exit 1
  fi
  node "${ROOT_DIR}/eval/scripts/validate_dataset.mjs" --dataset "${dataset_path}" --min-cases 1
done
node "${ROOT_DIR}/eval/scripts/validate_judge_prompt.mjs" "${ROOT_DIR}/eval/prompts/judge_pairwise.md"

dry_run=false
for ((i = 1; i <= $#; i++)); do
  if [[ "${!i}" == "--dry-run" ]]; then
    next_index=$((i + 1))
    if [[ ${next_index} -le $# && "${!next_index}" == "true" ]]; then
      dry_run=true
    fi
  fi
done

required_env=(
  BASELINE_API_BASE_URL
  BASELINE_API_KEY
  BASELINE_MODEL
  SMART_ROUTING_API_BASE_URL
  SMART_ROUTING_API_KEY
  SMART_ROUTING_MODEL
  JUDGE_API_BASE_URL
  JUDGE_API_KEY
  JUDGE_MODEL
)

if [[ "${dry_run}" != "true" ]]; then
  for key in "${required_env[@]}"; do
    if [[ -z "${!key:-}" ]]; then
      echo "Missing required env var: ${key}"
      exit 1
    fi
  done
fi

cd "${ROOT_DIR}"
node "${ROOT_DIR}/eval/scripts/run_eval.mjs" "$@"
