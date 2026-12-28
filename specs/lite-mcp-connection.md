---
id: MCPCONN-DOC
title: The MCP session stays connected when the shared daemon goes away
owner: specship
priority: high
---

<!-- id: MCPCONN-DOC -->
# The MCP session stays connected when the shared daemon goes away

`specship serve --mcp` usually runs as a thin session process. It answers the
MCP handshake itself and forwards tool calls to one shared daemon per project,
a detached background process. Until now the session process exited as soon
as its connection to the daemon closed. The MCP client then marked the server
disconnected for the rest of the session.

Found on 2026-12-28 on a client's Windows machine. Gemini CLI's `specship`
tool calls returned `Not connected` part-way through a session, right after
`specship doctor` had run in Gemini's shell. The model then fell back to
shell commands (`git log`, `mvn clean install`), and each of those asked for
approval, which is what the yolo tools exist to avoid. `specship doctor` in
the shell still reported the server healthy, because it starts a server of
its own.

The daemon can go away for reasons outside SpecShip's control: an operating
system ending a process tree, antivirus, or a crash. The session MUST
survive that (REQ-MCPCONN-001). Separately, a health check MUST NOT start or
end the shared daemon that real sessions use (REQ-MCPCONN-002).

Non-goals: finding out why a given daemon stopped (its `.specship/daemon.log`
records that); reconnecting after the MCP client itself has disconnected,
which only the client can do; and running a lost call again on the user's
behalf.

<!-- id: REQ-MCPCONN-001 -->
## The session MUST keep serving tool calls after it loses the daemon

When the session's connection to the daemon closes while the MCP client is
still connected, the session process MUST NOT exit. It MUST connect to a
daemon again, starting one if none is running, and give the new daemon the
session's `initialize` request so the daemon serves the same project. If no
daemon can be reached, the session MUST serve tool calls in its own process,
as it already does when the daemon never comes up.

A tool call that was sent to the daemon and not yet answered when the
connection closed MUST receive a JSON-RPC error saying the SpecShip daemon
stopped and the call should be made again. The session MUST NOT send that
call again by itself: yolo tools start services, commit and build, so
running one twice is not safe.

If the daemon is lost 3 times within 10 minutes, the session MUST stop
reconnecting and serve the rest of the session in its own process, so a
daemon that keeps failing cannot cause a loop of restarts.

Closing the MCP client's input MUST still end the session process, as
before.

implementations:
  - src/mcp/proxy.ts:runLocalHandshakeProxy

verifies:
  - __tests__/mcp-daemon-loss.test.ts:reqMcpconn001A1
  - __tests__/mcp-daemon-loss.test.ts:reqMcpconn001A2
  - __tests__/mcp-daemon-loss.test.ts:reqMcpconn001A3
  - __tests__/mcp-daemon-loss.test.ts:reqMcpconn001A4
  - __tests__/mcp-daemon-loss.test.ts:reqMcpconn001A5

properties: none — the behaviour is a sequence of process and socket events; the examples drive a real session process against real daemons

## Acceptance
<!-- id: REQ-MCPCONN-001.A1 -->
- After the daemon serving a session is killed, the session process is
  still running, and the next `tools/call` returns a result, not an error.
<!-- id: REQ-MCPCONN-001.A2 -->
- A `tools/call` the daemon had not answered when it was killed receives a
  JSON-RPC error whose message says the daemon stopped and to call the tool
  again, and the call is not run a second time.
<!-- id: REQ-MCPCONN-001.A3 -->
- When the daemon is lost and no daemon can be reached again, the next
  `tools/call` is answered by the session process itself.
<!-- id: REQ-MCPCONN-001.A4 -->
- After the third loss within 10 minutes, the session stops starting
  daemons and answers the next `tools/call` itself.
<!-- id: REQ-MCPCONN-001.A5 -->
- Closing the session's input still ends the session process.

<!-- id: REQ-MCPCONN-002 -->
## `specship doctor` MUST NOT start or use the shared daemon

The doctor check "MCP server boots" starts a server to prove one can answer
an `initialize` request. That server MUST run in its own process only. It
MUST NOT start the project's shared daemon or connect to a running one, so
ending the check cannot end, or leave behind, a daemon that real sessions
depend on.

implementations:
  - src/health/smoke-check.ts:probeMcpBoot

verifies:
  - __tests__/mcp-daemon-loss.test.ts:reqMcpconn002A1

properties: none — one fixed check run; the example runs it against a real initialized project

## Acceptance
<!-- id: REQ-MCPCONN-002.A1 -->
- Running the boot check in an initialized project with no daemon running
  reports the server as booting, and leaves no daemon lock file and no
  daemon process behind.
