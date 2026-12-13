/*
 * Common questions. The answers name no limit or duration: those are the
 * server's settings, and the app shows them where they apply. The privacy
 * answers say what docs/security.md says, its one exception included.
 */

const QUESTIONS = [
  {
    q: 'Can clipboard.now read what I send?',
    a: "No, and neither can your network or the storage it passes through. Everything is encrypted on your device, and only the devices you send to hold the keys. We see only what's needed to deliver it: its size, its type, when it was sent and downloaded, which devices and IP addresses are involved and, if you're logged in, your account. Never file names or content. One exception if you're logged in: your devices join your own clipboards by themselves, trusting our server, so a dishonest server could fake a clipboard that looks like it comes from one of your devices, and read what you send back in it. Don't take our word for it: the code is open, and you can run it yourself.",
  },
  {
    q: 'Who can see my device under "On this network"?',
    a: 'Anyone online from the same internet connection, such as people on the same office or café Wi-Fi. They only see its name (a random fruit name, unless you rename it), the device type and OS. Nobody can join your clipboard unless you invite them or approve them.',
  },
  {
    q: 'How many devices can join a clipboard?',
    a: "That depends on the server's limits, which can be higher when you're logged in. When there's a limit, your clipboard shows it next to how many devices are in it. Each device sees only you, never the others in the clipboard.",
  },
  {
    q: 'How long does a clipboard last?',
    a: 'A clipboard lives only in the browser tab that started it, and a second tab starts its own. Closing or reloading that tab closes it if nobody has joined yet. If someone has, they can still download what you shared until it closes. It also closes after a while with no activity. Anyone joining or anything being added resets the clock, and you can extend it. Every clipboard also closes after a set maximum time, whatever happens in it, and its card shows how long it has left. When it closes, everything left in it is deleted.',
  },
  {
    q: 'What\'s the difference between "My devices" and a link?',
    a: 'Your own devices are linked to your account, so they join your clipboards on their own while the device that started them is online. A code, link or QR code works for anyone, anywhere, but you approve each person before they get anything. A new device on your account asks once: you trust it, and from then on it joins on its own.',
  },
  {
    q: "What's the check code when someone asks to join?",
    a: 'A 4-character code, such as K7Q2, that both devices work out from their own keys. If someone in between, even our server, swapped a key, the two screens show different codes: then reject or cancel. Checking it is optional, but worth a glance before you approve someone.',
  },
  {
    q: 'Do I need an account?',
    a: 'No. You only need to log in to see and send to your own devices from anywhere.',
  },
  {
    q: 'Can I run it myself?',
    a: 'Yes. clipboard.now is open source and runs with Docker on your own servers, with no Firebase or specific cloud required.',
  },
];

export function Faq() {
  return (
    <section className="faq">
      <div className="wrap" style={{ maxWidth: 860 }}>
        <div className="overline">Questions</div>
        <h2>Common questions</h2>
        {QUESTIONS.map(({ q, a }, i) => (
          <details key={q} open={i === 0}>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
