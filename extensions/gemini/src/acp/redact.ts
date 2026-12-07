/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Takes what identifies the user, or lets someone in, out of text that leaves
// the machine: a problem report's log lines, and Debug mode's evidence. Email
// addresses, the account and project the user named, the home folder, and
// anything that looks like a key, token, password or cookie, in a header, an
// assignment, a URL or a command line. What is left still reads
// as the same log, with each removed thing named by its kind.

export interface RedactOptions {
	/** The user's account name, project id and other words to take out whole. */
	readonly names?: readonly string[];
	/** The home folder, written as `~`. */
	readonly home?: string;
}

// Every expression here does work in proportion to the text: a log can hold one
// very long line, and an expression that tried each place in it against the
// rest of it would take minutes.

/** An address. It starts where its run of characters does, so a long run with no `@` is read once. */
const email = /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/**
 * The names that hold a credential, alone or at the end of a longer name: `password`, `DB_PASSWORD`,
 * `clientSecret`, `MY_API_TOKEN`, `AWS_SECRET_ACCESS_KEY`. The name must end there, so that `tokens: 1234`
 * and `token_count=5` are statistics still.
 */
const credentialKey = 'authorization|bearer|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?access[_-]?key|(?:secret|private|access)[_-]?key|secret|password|passwd|passphrase|token|set-cookie|cookie';
/** A credential in quotes, which is the whole of what the quotes hold, spaces and all: `"authorization":"Bearer a.b"`, `password="two words"`, `'cookie': 'a=b; c=d'`, `"private_key": "-----BEGIN ..."`. */
const quotedCredential = new RegExp(`(${credentialKey})\\b(["']?\\s*[:=]\\s*)(?:"((?:bearer|basic)\\s+(?!\\s))?(?:[^"\\\\\\r\\n]|\\\\.)*"|'((?:bearer|basic)\\s+(?!\\s))?(?:[^'\\\\\\r\\n]|\\\\.)*')`, 'gi');
/**
 * A header, query or assignment that hands over a credential: `Authorization: Bearer x`, `Authorization: Basic x`,
 * `api_key=x`, `"token": "x"`, and a variable named after one (`JIRA_API_TOKEN=x`, `GITLAB_TOKEN=x`), whose
 * name runs into the key word with no word boundary.
 */
const credentialPair = new RegExp(`(${credentialKey})\\b(["']?\\s*[:=]\\s*(?:(?:bearer|basic)\\s+)?)(["']?)([^\\s"',;&]+)\\3`, 'gi');
/** A `Cookie:` or `Set-Cookie:` header, whose value is the rest of the line: `a=b; c=d` is several words. */
const cookieHeader = /(["']?)\b(set-cookie|cookie)([ \t]*:[ \t]*)([^\s"'][^\r\n]*)/gi;
/** The password in a URL's user info: `postgres://user:pass@host/db` keeps its scheme, user and host. */
const urlPassword = /(:\/\/[^\s/:@"'<>]*:)[^\s/"'<>]+@/g;
/** The password given to curl with the user: `-u user:pass`, `--user user:pass`. */
const curlUser = /((?:^|\s)(?:-u|--user|--proxy-user)(?:\s+|=)["']?[^\s:"']+:)[^\s"']+/gm;
/** The line that opens a private key in PEM form. */
const privateKeyStart = /-----BEGIN (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY(?: BLOCK)?-----/g;
/**
 * A bare key or token: Google API keys, GitLab, GitHub, Atlassian, SonarQube and Slack tokens, AWS access key ids,
 * `sk-` keys, JWTs, long base64 or hex runs.
 */
const bareSecret = /\b(?:AIza[0-9A-Za-z_-]{30,}|glpat-[0-9A-Za-z_-]{16,}|gh[pousr]_[0-9A-Za-z]{30,}|github_pat_[0-9A-Za-z_]{20,}|ATATT3[0-9A-Za-z_-]{20,}=?[0-9A-F]*|sq[up]_[0-9a-f]{40}|xox[abprs]-[0-9A-Za-z-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|sk-[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z_-]{20,}|eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}|[0-9a-f]{40,}|[0-9A-Za-z+/]{48,}={0,2})\b/g;

/** `text` with each private key in PEM form taken out, from its first line to its last, or to the end when the last is missing. */
function withoutPrivateKeys(text: string): string {
	let out = '';
	let from = 0;
	for (const start of text.matchAll(privateKeyStart)) {
		if (start.index < from) {
			continue;
		}
		const last = text.indexOf('-----END ', start.index + start[0].length);
		const close = last < 0 ? -1 : text.indexOf('-----', last + 9);
		out += `${text.slice(from, start.index)}[redacted]`;
		from = close < 0 ? text.length : close + 5;
	}
	return out + text.slice(from);
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `text` with the user's identity and any credential-looking value taken out. */
export function redact(text: string, options: RedactOptions = {}): string {
	let out = text;
	if (options.home) {
		const home = options.home.replace(/[\\/]+$/, '');
		out = out.split(home).join('~');
		// The same folder written with the other separator, as Windows paths come either way.
		const other = home.includes('\\') ? home.replace(/\\/g, '/') : home.replace(/\//g, '\\');
		if (other !== home) {
			out = out.split(other).join('~');
		}
	}
	out = withoutPrivateKeys(out);
	// A header written inside quotes (`-H "Cookie: a=b"`) ends at the quote, not at the line's end.
	out = out.replace(cookieHeader, (_, opening: string, key: string, between: string, value: string) => {
		const end = opening ? value.indexOf(opening) : -1;
		return `${opening}${key}${between}[redacted]${end < 0 ? '' : value.slice(end)}`;
	});
	out = out.replace(quotedCredential, (match: string, key: string, between: string, double: string | undefined, single: string | undefined) => {
		const quote = match[match.length - 1];
		return `${key}${between}${quote}${double ?? single ?? ''}[redacted]${quote}`;
	});
	out = out.replace(credentialPair, (_, key: string, between: string, quote: string) => `${key}${between}${quote}[redacted]${quote}`);
	out = out.replace(urlPassword, '$1[redacted]@');
	out = out.replace(curlUser, '$1[redacted]');
	out = out.replace(email, '[email]');
	out = out.replace(bareSecret, '[redacted]');
	for (const name of (options.names ?? []).filter(name => name.trim().length >= 3)) {
		out = out.replace(new RegExp(escapeRegExp(name), 'gi'), '[name]');
	}
	return out;
}
