/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { redact } from '../../src/acp/redact';
import { limitMs, medianMs } from '../timing';

describe('redact', () => {
	it('takes out emails, the named account and project, and the home folder', () => {
		const text = 'Signed in as sam.rivera@acme.com (Sam Rivera) on project acme-checkout-prod; log at /Users/sam/Library/Logs/gemini.log';
		expect(redact(text, { names: ['Sam Rivera', 'acme-checkout-prod'], home: '/Users/sam' }))
			.toBe('Signed in as [email] ([name]) on project [name]; log at ~/Library/Logs/gemini.log');
	});

	it('takes out credentials by their key and tokens by their shape', () => {
		const text = [
			'Authorization: Bearer ya29.a0AfH6SMBx-very-long-token-value-here-1234567890',
			'api_key=AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBxY',
			'"refresh_token": "1//0g-abcdefghijklmnop"',
			'GITLAB_TOKEN=glpat-AbCdEfGhIjKlMnOpQrSt',
			'jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
			'commit 3b2a1c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b was fine',
		].join('\n');
		expect(redact(text).split('\n')).toEqual([
			'Authorization: Bearer [redacted]',
			'api_key=[redacted]',
			'"refresh_token": "[redacted]"',
			'GITLAB_TOKEN=[redacted]',
			'jwt [redacted]',
			'commit [redacted] was fine',
		]);
	});

	it('takes out a credential whose variable name runs into the key word, a Basic header, and the team tools\' own token shapes', () => {
		const text = [
			'JIRA_API_TOKEN=ATATT3xFfGF0T2v8q-ZkXlAbCdEfGhIjKlMnOpQrStUvWxYz0123456789=1A2B3C4D',
			'SONAR_TOKEN=squ_0123456789abcdef0123456789abcdef01234567',
			'Authorization: Basic dXNlcjpwYXNz',
			'GITLAB_TOKEN=abc123def456',
			'token ATATT3xFfGF0T2v8q-ZkXlAbCdEfGhIjKlMnOpQrStUvWxYz0123456789=1A2B3C4D in the log',
			'key sqp_0123456789abcdef0123456789abcdef01234567 and xoxb-1234567890-abcdefghij too',
		].join('\n');
		expect(redact(text).split('\n')).toEqual([
			'JIRA_API_TOKEN=[redacted]',
			'SONAR_TOKEN=[redacted]',
			'Authorization: Basic [redacted]',
			'GITLAB_TOKEN=[redacted]',
			'token [redacted] in the log',
			'key [redacted] and [redacted] too',
		]);
	});

	it('takes out the whole of a header\'s value, in JSON and as a header line', () => {
		const text = [
			'{"authorization":"Bearer abc.def","host":"api.example.com"}',
			'{"Authorization": "Basic dXNlcjpwYXNz", "accept": "*/*"}',
			'Authorization: Bearer abc.def-ghi',
			'{"cookie":"sid=abc; theme=dark","accept":"*/*"}',
			'Cookie: sid=abc; theme=dark',
			'Set-Cookie: sid=abc; Path=/; HttpOnly',
			'curl -H "Cookie: sid=abc; theme=dark" -H \'Authorization: Bearer abc.def\' https://api.example.com/v1',
			'cookie=abc&page=2',
		].join('\n');
		expect(redact(text).split('\n')).toEqual([
			'{"authorization":"Bearer [redacted]","host":"api.example.com"}',
			'{"Authorization": "Basic [redacted]", "accept": "*/*"}',
			'Authorization: Bearer [redacted]',
			'{"cookie":"[redacted]","accept":"*/*"}',
			'Cookie: [redacted]',
			'Set-Cookie: [redacted]',
			'curl -H "Cookie: [redacted]" -H \'Authorization: Bearer [redacted]\' https://api.example.com/v1',
			'cookie=[redacted]&page=2',
		]);
	});

	it('takes out a quoted value with spaces in it, and the value of a key inside a longer name', () => {
		const text = [
			'password="two words" user="sam"',
			'{\'password\': \'two words\', \'retries\': 3}',
			'"password": "a \\"quoted\\" word", "port": 5432',
			'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
			'DB_PASSWORD=hunter2',
			'MY_API_TOKEN: abc123',
			'clientSecret: "s3cr3t value"',
			'clientSecret=abc123 retries=3',
			'private_key = "abc def"',
			'passphrase=correct-horse',
		].join('\n');
		expect(redact(text).split('\n')).toEqual([
			'password="[redacted]" user="sam"',
			'{\'password\': \'[redacted]\', \'retries\': 3}',
			'"password": "[redacted]", "port": 5432',
			'AWS_SECRET_ACCESS_KEY=[redacted]',
			'DB_PASSWORD=[redacted]',
			'MY_API_TOKEN: [redacted]',
			'clientSecret: "[redacted]"',
			'clientSecret=[redacted] retries=3',
			'private_key = "[redacted]"',
			'passphrase=[redacted]',
		]);
	});

	it('takes the password out of a URL and a curl command, and keeps the rest of both', () => {
		const text = [
			'DATABASE_URL=postgres://app:s3cr3t@db.internal:5432/shop',
			'cloning https://oauth2:abcdef123456@gitlab.example.com/team/repo.git',
			'redis://:p@ss@cache:6379/0',
			'curl -u sam:hunter2 https://api.example.com/v1',
			'curl --user "sam:hunter2" --proxy-user=proxy:pw https://api.example.com/v1',
		].join('\n');
		expect(redact(text).split('\n')).toEqual([
			'DATABASE_URL=postgres://app:[redacted]@db.internal:5432/shop',
			'cloning https://oauth2:[redacted]@gitlab.example.com/team/repo.git',
			'redis://:[redacted]@cache:6379/0',
			'curl -u sam:[redacted] https://api.example.com/v1',
			'curl --user "sam:[redacted]" --proxy-user=proxy:[redacted] https://api.example.com/v1',
		]);
	});

	it('takes out keys known by how they start, and private keys in PEM form', () => {
		const pem = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEpAIBAAKCAQEA7x', 'q8Yw==', '-----END RSA PRIVATE KEY-----'];
		const text = [
			'aws AKIAIOSFODNN7EXAMPLE and ASIAIOSFODNN7EXAMPLE',
			'github ghp_0123456789abcdefghijABCDEFGHIJ012345 github_pat_11ABCDEFG0abcdefghij_0123',
			'gitlab glpat-AbCdEfGhIjKlMnOpQrSt',
			'slack xoxb-1234567890-abcdefghij xoxa-1234567890-abcdefghij xoxp-1234567890-abcdefghij xoxr-1234567890-abcdefghij xoxs-1234567890-abcdefghij',
			'model sk-proj-0123456789abcdefghij0123',
			'google AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBxY',
			`key ${pem.join('\n')} after`,
			'cut -----BEGIN OPENSSH PRIVATE KEY-----',
			'b3BlbnNzaC1rZXktdjEAAAAA',
		].join('\n');
		expect(redact(text).split('\n')).toEqual([
			'aws [redacted] and [redacted]',
			'github [redacted] [redacted]',
			'gitlab [redacted]',
			'slack [redacted] [redacted] [redacted] [redacted] [redacted]',
			'model [redacted]',
			'google [redacted]',
			'key [redacted] after',
			'cut [redacted]',
		]);
	});

	it('takes the secrets out of an .envrc, a Terraform state and a service account\'s key file', () => {
		const envrc = ['export PGPASSWORD=\'two words\'', 'export AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE', 'export AWS_SECRET_ACCESS_KEY="wJalrXUtnFEMI/K7MDENG"', 'export GITHUB_TOKEN=abc123', 'export NODE_ENV=production'].join('\n');
		expect(redact(envrc).split('\n')).toEqual([
			'export PGPASSWORD=\'[redacted]\'', 'export AWS_ACCESS_KEY_ID=[redacted]', 'export AWS_SECRET_ACCESS_KEY="[redacted]"', 'export GITHUB_TOKEN=[redacted]', 'export NODE_ENV=production',
		]);
		const state = JSON.stringify({ resources: [{ type: 'aws_db_instance', instances: [{ attributes: { username: 'app', password: 'two words', secret_key: 'abc/def', port: 5432 } }] }] });
		expect(redact(state)).toBe('{"resources":[{"type":"aws_db_instance","instances":[{"attributes":{"username":"app","password":"[redacted]","secret_key":"[redacted]","port":5432}}]}]}');
		const account = JSON.stringify({ type: 'service_account', project_id: 'shop', private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\nkqhkiG9w0=\n-----END PRIVATE KEY-----\n', client_id: '1234' }, undefined, 2);
		expect(redact(account).split('\n')).toEqual(['{', '  "type": "service_account",', '  "project_id": "shop",', '  "private_key": "[redacted]",', '  "client_id": "1234"', '}']);
	});

	it('leaves prose, statistics and a URL with no user in it alone', () => {
		const lines = [
			'the password field is empty',
			'token count: 1234',
			'tokens: 1234, total_tokens=5678, token_count: 9, tokenCount=10, max_output_tokens: 4096',
			'see https://example.com:8443/docs/page?tab=2#top and http://localhost:3000/',
			'{"url":"https://example.com:8443","retries":3}',
			'The secret to a good cookie is butter; the key is patience.',
			'git push -u origin main',
			'skipped 3 tasks; sk-learn was not installed',
			'no private key was found in the bearer\'s session',
		];
		expect(redact(lines.join('\n')).split('\n')).toEqual(lines);
	});

	it('reads a very long line once', () => {
		const text = [`${'a'.repeat(200000)} ${'ab_'.repeat(60000)} ${'a.'.repeat(100000)}`, `${'://a:'.repeat(40000)}`, `${'password="'.repeat(20000)}`, `${'-----BEGIN PRIVATE KEY----- '.repeat(5000)}`].join('\n');
		expect(medianMs(3, () => redact(text))).toBeLessThan(limitMs(500));
	});

	it('leaves ordinary log lines alone', () => {
		const line = '2026-10-30 09:34:38.045 [info] Agent ready (gemini 0.66.0); session 7f3a ready in 812 ms; mode autoEdit';
		expect(redact(line, { names: ['ab'], home: '/Users/sam' })).toBe(line);
	});
});
