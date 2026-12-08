# Security policy

clipboard.now promises end-to-end encryption: the server and storage must never be able to read what users
send. We take any report that challenges that promise seriously.

## Reporting a vulnerability

Email **hello@nweb.xyz** with:

- what you found and its impact,
- steps to reproduce (a proof of concept helps),
- the affected component and version or commit.

Please **don't open a public issue or pull request** for a vulnerability, and give us reasonable time to fix it
before you disclose it. We'll acknowledge your report, keep you updated, and credit you if you wish.

## In scope

- Anything that lets the server, storage, a network observer or another user read or change transferred
  content, keys or secrets.
- Weaknesses in joining a session (session link, QR code, invites) or approval, such as guessing, replay or
  hijacking, or a receiver reading another receiver's items.
- Authentication and authorization flaws (seeing or removing another user's devices or items).
- Items that aren't deleted when their session ends.
- Leaks of plaintext or keys into logs, errors or analytics.

## Out of scope

- Attacks that need a compromised device (malware on the sender's or receiver's machine).
- Volume-based denial of service against the hosted service.
- Seeing that another device is online on the same network ("On this network" works this way by design;
  joining a session still needs an invite or approval).
