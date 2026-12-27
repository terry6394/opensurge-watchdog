#!/bin/bash
set -eu
cd "$(dirname "$0")/../pi"
if [[ -f package-lock.json ]]; then op=ci; else op=install; fi
npm "$op" --ignore-scripts --fetch-retries=1 --fetch-timeout=20000 --no-fund --no-audit
node --input-type=module -e 'import {createModels} from "@earendil-works/pi-ai";import {deepseekProvider} from "@earendil-works/pi-ai/providers/deepseek";const m=createModels();m.setProvider(deepseekProvider());console.log("Pi AI provider ready")'
cd ..
node --test tests/pi.test.mjs
