#!/bin/bash
# Быстрая проверка синтаксиса всех JS-файлов проекта.
set -e
cd "$(dirname "$0")/.."
for f in main.js preload.js tracking.js ui/app.js ui/label.js dev/test-tracking.js dev/test-main.js dev/test-stencil.js dev/test-ui-flows.js dev/smoke-main.js dev/mock-preload.js; do
  if [ -f "$f" ]; then node --check "$f"; fi
done
echo SYNTAX_OK
