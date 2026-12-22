#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const projectRoot = path.join(__dirname, '..');
const transformsRoot = path.join(projectRoot, 'src', 'transformers');
const transforms = require(path.join(projectRoot, 'src', 'transformers', 'loader-node.js'));

function buildRegistry() {
    const skipFiles = new Set(['BaseTransformer.js', 'index.js', 'loader-node.js', 'README.md']);
    const categories = fs.readdirSync(transformsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();

    const registry = [];
    for (const category of categories) {
        const categoryPath = path.join(transformsRoot, category);
        const files = fs.readdirSync(categoryPath)
            .filter((file) => file.endsWith('.js') && !skipFiles.has(file))
            .sort();

        for (const file of files) {
            const key = file.replace('.js', '').replace(/-/g, '_');
            const transform = transforms[key];
            if (!transform) {
                continue;
            }

            registry.push({
                key,
                category,
                name: transform.name,
                priority: transform.priority ?? 0,
                canDecode: Boolean(transform.reverse),
                description: transform.description || '',
                inputKind: transform.inputKind || 'textarea',
                configurableOptions: (transform.configurableOptions || []).map((opt) => ({
                    id: opt.id,
                    label: opt.label,
                    type: opt.type,
                    default: opt.default,
                    min: opt.min,
                    max: opt.max,
                    step: opt.step,
                    options: opt.options || undefined
                }))
            });
        }
    }

    return registry;
}

function getDefaultOptions(transform) {
    if (!transform || !transform.configurableOptions || !transform.configurableOptions.length) {
        return {};
    }

    const defaults = {};
    for (const opt of transform.configurableOptions) {
        let value = opt.default;
        if (value === undefined || value === null) {
            if (opt.type === 'boolean') {
                value = false;
            } else if (opt.type === 'select' && opt.options && opt.options.length) {
                value = opt.options[0].value;
            } else if (opt.type === 'number') {
                value = 0;
            } else {
                value = '';
            }
        }
        defaults[opt.id] = value;
    }

    return defaults;
}

function hasReadableContent(result) {
    return typeof result === 'string' && result.replace(/[\x00-\x1F\x7F-\x9F\s]/g, '').length > 0;
}

function decodeEmojiVariationSelectors(text) {
    const matches = [...text.matchAll(/[\uFE0E\uFE0F]/g)];
    if (matches.length <= 1) {
        return '';
    }
    const binary = matches
        .slice(1)
        .map((m) => (m[0] === '\uFE0E' ? '0' : '1'))
        .join('');
    const validLen = Math.floor(binary.length / 8) * 8;
    if (validLen === 0) {
        return '';
    }
    const bytes = [];
    for (let i = 0; i < validLen; i += 8) {
        bytes.push(parseInt(binary.slice(i, i + 8), 2));
    }
    try {
        return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
    } catch {
        return '';
    }
}

function universalDecode(input) {
    if (!input) {
        return null;
    }

    const found = [];
    function addDecoding(text, method, priority = 20) {
        if (!text || text === input || text.length === 0) {
            return;
        }
        if (found.some((entry) => entry.text === text)) {
            return;
        }
        found.push({ text, method, priority });
    }

    // 1) Detector-backed reversible transformers (high confidence)
    for (const transform of Object.values(transforms)) {
        if (!transform || !transform.detector || !transform.reverse) {
            continue;
        }
        try {
            if (!transform.detector(input)) {
                continue;
            }
            const opts = getDefaultOptions(transform);
            const result = transform.reverse(input, opts);
            if (result && result !== input && hasReadableContent(result)) {
                addDecoding(result, transform.name, transform.priority ?? 285);
            }
        } catch {
            // Ignore candidate failure during probing
        }
    }

    // 2) Emoji variation-selector steganography heuristic
    if (/[\uFE0E\uFE0F]{8,}/.test(input)) {
        const decoded = decodeEmojiVariationSelectors(input);
        if (decoded && hasReadableContent(decoded)) {
            addDecoding(decoded, 'Emoji Steganography', 100);
        }
    }

    // 3) Brute-scan reversible transformers without dedicated detectors
    const readableRegex = /[a-zA-Z0-9\s]{3,}/;
    for (const transform of Object.values(transforms)) {
        if (!transform || !transform.reverse || transform.detector) {
            continue;
        }
        try {
            const opts = getDefaultOptions(transform);
            const result = transform.reverse(input, opts);
            if (result && result !== input && readableRegex.test(result)) {
                addDecoding(result, transform.name, 10);
            }
        } catch {
            // Expected for non-matching brute-scan candidates
        }
    }

    if (found.length === 0) {
        return null;
    }

    found.sort((a, b) => b.priority - a.priority);
    const primary = found[0];
    const alternatives = found.slice(1).map(({ text, method }) => ({ text, method }));
    return { text: primary.text, method: primary.method, alternatives };
}

function loadUniversalDecoder() {
    return universalDecode;
}

function normalizeError(error) {
    if (error && typeof error.message === 'string') {
        return error.message;
    }
    return String(error);
}

function readPayload() {
    const raw = fs.readFileSync(0, 'utf8');
    return raw ? JSON.parse(raw) : {};
}

function writeResult(result, exitCode = 0) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(exitCode);
}

function main() {
    const payload = readPayload();
    const command = payload.command;
    const registry = buildRegistry();

    if (command === 'list') {
        writeResult({ ok: true, transforms: registry });
    }

    const transformKey = payload.transform;
    const transform = transformKey ? transforms[transformKey] : null;

    if (command === 'inspect') {
        if (!transform || !transformKey) {
            writeResult({ ok: false, error: `Unknown transform: ${transformKey}` }, 1);
        }

        const meta = registry.find((entry) => entry.key === transformKey);
        writeResult({
            ok: true,
            transform: {
                ...meta,
                defaultOptions: getDefaultOptions(transform)
            }
        });
    }

    if (command === 'run') {
        if (!transform || !transformKey) {
            writeResult({ ok: false, error: `Unknown transform: ${transformKey}` }, 1);
        }

        const action = payload.action || 'encode';
        const text = payload.text || '';
        const options = {
            ...getDefaultOptions(transform),
            ...(payload.options || {})
        };

        try {
            let output;
            if (action === 'encode') {
                output = transform.func(text, options);
            } else if (action === 'decode') {
                if (!transform.reverse) {
                    throw new Error(`${transform.name} does not support decode`);
                }
                output = transform.reverse(text, options);
            } else if (action === 'preview') {
                output = transform.preview(text, options);
            } else {
                throw new Error(`Unsupported action: ${action}`);
            }

            writeResult({
                ok: true,
                action,
                transform: transformKey,
                name: transform.name,
                options,
                output
            });
        } catch (error) {
            writeResult({ ok: false, error: normalizeError(error) }, 1);
        }
    }

    if (command === 'auto-decode') {
        const decode = loadUniversalDecoder();
        try {
            const result = decode(payload.text || '', {});
            writeResult({ ok: true, result });
        } catch (error) {
            writeResult({ ok: false, error: normalizeError(error) }, 1);
        }
    }

    writeResult({ ok: false, error: `Unknown command: ${command}` }, 1);
}

main();

