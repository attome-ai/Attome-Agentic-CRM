# Drain under load, single mode, 2026-11-23

AB7-T10, written by `loadtest/scripts/run-drain-exercise.ps1 -Mode single` at commit `f83cd8aaf`.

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
| crud_read | 87908 | 0 | 0 |
| mutating_write | 24585 | 0 | 0 |

## Timeline

- 05:38:42 load starts: crud_read + mutating_write for 120 s against http://host.docker.internal:7900
- 05:39:12 POST /restart (at 30 s)
- 05:39:27 restart answered 200
- 05:39:52 POST /restart (at 70 s)
- 05:41:26 restart answered 200
- 05:41:26 load ends
