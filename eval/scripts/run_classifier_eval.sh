#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

packages/core/node_modules/.bin/tsx eval/scripts/run_classifier_eval.ts "$@"
