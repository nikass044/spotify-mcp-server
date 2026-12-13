import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OP_REF_PREFIX = 'op://';
const FALLBACK_OP_PATHS = ['/opt/homebrew/bin/op', '/usr/local/bin/op'];

export type OpSecretResolver = (
  refs: string[],
  account?: string,
) => Map<string, string>;

const secretCache = new Map<string, string>();
let secretResolver: OpSecretResolver = resolveWithOpCli;

export function isOpSecretReference(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(OP_REF_PREFIX);
}

export function clearOpSecretCache(): void {
  secretCache.clear();
}

export function setOpSecretResolver(
  resolver: OpSecretResolver | undefined,
): void {
  secretResolver = resolver ?? resolveWithOpCli;
}

function cacheKey(ref: string, account?: string): string {
  return `${account ?? ''}\0${ref}`;
}

function execOpInject(binary: string, args: string[]): string {
  return execFileSync(binary, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runOpInject(args: string[]): string {
  try {
    return execOpInject('op', args);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      const fallback = FALLBACK_OP_PATHS.find((p) => fs.existsSync(p));
      if (!fallback) {
        throw new Error(
          '1Password CLI ("op") was not found on PATH or in standard locations. Install 1Password CLI to resolve op:// secret references.',
        );
      }
      return execOpInject(fallback, args);
    }
    throw error;
  }
}

function formatOpError(error: unknown): string {
  if (
    error &&
    typeof error === 'object' &&
    'stderr' in error &&
    typeof (error as { stderr?: unknown }).stderr === 'string' &&
    (error as { stderr: string }).stderr.trim().length > 0
  ) {
    return (error as { stderr: string }).stderr.trim();
  }
  return error instanceof Error ? error.message : String(error);
}

function resolveWithOpCli(
  refs: string[],
  account?: string,
): Map<string, string> {
  const uniqueRefs = [...new Set(refs)];
  const separator = `\n---OP_SEP_${crypto.randomBytes(12).toString('hex')}---\n`;
  const template = `${separator}${uniqueRefs.map((ref) => `{{ ${ref} }}`).join(separator)}${separator}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotify-mcp-op-'));
  const templatePath = path.join(tmpDir, 'template.txt');
  fs.writeFileSync(templatePath, template, { encoding: 'utf8', mode: 0o600 });

  const args = ['inject', '-i', templatePath];
  if (account) {
    args.push('--account', account);
  }

  let output: string;
  try {
    output = runOpInject(args);
  } catch (error) {
    const message = formatOpError(error);
    if (message.includes('1Password CLI ("op") was not found')) {
      throw error;
    }
    throw new Error(
      `Failed to resolve 1Password secret reference(s): ${message}`,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const parts = output.split(separator);
  if (parts.length < uniqueRefs.length + 2) {
    throw new Error(
      `Unexpected 1Password CLI output when resolving ${uniqueRefs.length} secret reference(s).`,
    );
  }

  const resolved = new Map<string, string>();
  for (let i = 0; i < uniqueRefs.length; i += 1) {
    const value = parts[i + 1];
    if (!value) {
      throw new Error(
        `1Password secret reference resolved to an empty value: ${uniqueRefs[i]}`,
      );
    }
    resolved.set(uniqueRefs[i], value);
  }
  return resolved;
}

export function resolveOpSecrets(
  refs: string[],
  account?: string,
): Map<string, string> {
  const result = new Map<string, string>();
  const missing: string[] = [];

  for (const ref of refs) {
    const cached = secretCache.get(cacheKey(ref, account));
    if (cached !== undefined) {
      result.set(ref, cached);
    } else if (!missing.includes(ref)) {
      missing.push(ref);
    }
  }

  if (missing.length > 0) {
    const fetched = secretResolver(missing, account);
    for (const ref of missing) {
      const value = fetched.get(ref);
      if (!value) {
        throw new Error(
          `1Password secret reference resolved to an empty value: ${ref}`,
        );
      }
      secretCache.set(cacheKey(ref, account), value);
      result.set(ref, value);
    }
  }

  return result;
}
