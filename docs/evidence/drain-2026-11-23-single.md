# Drain under load, single mode, 2026-11-23

AB7-T10, written by `loadtest/scripts/run-drain-exercise.ps1 -Mode single` at commit `15a889f60`.

**Result: PASS: no failed request.**

## Hardware

- CPU: AMD Ryzen 9 9950X3D 16-Core Processor           (32 logical processors)
- Memory: 61.6 GB
- OS: Microsoft Windows 10.0.26200 

## Method

- Check LOADTEST_ACK, the loadtest database name and seed.ps1's seed-info.json.
- Start 'attome supervise' on 0.0.0.0:7900 (control 127.0.0.1:7901) and wait for /health/ready.
- Run k6 crud_read.js and mutating_write.js together for 120 s against the node.
- POST /restart (X-Supervisor-Token) at 30 s and again at 70 s; each must answer 200.
- Wait for both k6 runs; fail (exit 1) if either reports http_req_failed above 0.
- Stop the supervisor (POST /stop) and write docs/evidence/drain-<date>-single.md.

## Requests

| Scenario | Requests | Failed | Failed rate |
|---|---|---|---|
| crud_read | 87356 | 0 | 0 |
| mutating_write | 24458 | 0 | 0 |

## Timeline

- 11:28:09 load starts: crud_read + mutating_write for 120 s against http://host.docker.internal:7900
- 11:28:39 POST /restart (at 30 s)
- 11:28:53 restart answered 200
- 11:29:19 POST /restart (at 70 s)
- 11:29:33 restart answered 200
- 11:30:11 load ends
