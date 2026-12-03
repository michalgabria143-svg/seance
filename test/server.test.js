'use strict';

// Subtask 4.1 smoke tests: start(port) boots a real HTTP server on an
// ephemeral port, serves the static front end, attaches Socket.IO, and
// importing the module alone does not start a listener.

import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('server module skeleton (10.1, 10.2)', () => {
  const servers = [];
  afterAll(async () => {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  });

  it('start(0) returns an HTTP server listening on an ephemeral port', async () => {
    const server = start(0);
    servers.push(server);
    const addr = await server.ready;
    expect(typeof addr.port).toBe('number');
    expect(addr.port).toBeGreaterThan(0);
  });

  it('serves the static public/ front end', async () => {
    const server = start(0);
    servers.push(server);
    const { port } = await server.ready;
    const body = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/' }, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ code: res.statusCode, data }));
      }).on('error', reject);
    });
    expect(body.code).toBe(200);
    expect(body.data.toLowerCase()).toContain('<!doctype html>');
  });

  it('exposes Socket.IO on the same HTTP server', async () => {
    const server = start(0);
    servers.push(server);
    const { port } = await server.ready;
    const res = await fetch(`http://127.0.0.1:${port}/socket.io/?EIO=4&transport=polling`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('0');
  });

  it('exposes in-memory state factories and io instance', async () => {
    const server = start(0);
    servers.push(server);
    await server.ready;
    expect(server.io).toBeTruthy();
    expect(server.state.clients).toBeInstanceOf(Map);
    expect(server.state.waitingPool).toEqual([]);
    expect(server.state.chats).toBeInstanceOf(Map);
    expect(server.state.blockedPairs).toBeInstanceOf(Set);
  });

  it('requiring the module does not start a listener', () => {
    // Separate process: a bare require with no listener lets the event
    // loop empty, so the process exits on its own. If start() ran at
    // import time, the listener would keep the process alive and this
    // execFileSync would hang until the test times out.
    const out = execFileSync(
      process.execPath,
      ['-e', "require('./server.js');"],
      { cwd: path.join(__dirname, '..'), timeout: 5000 }
    );
    expect(out.toString()).toBe('');
  });
});
