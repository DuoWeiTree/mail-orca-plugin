# Mail (邮件) for Orca

English | [简体中文](README.zh-CN.md)

All your inboxes in one chat-like view. AI drafts the replies, you press Send. Gmail, iCloud, QQ Mail and other IMAP mailboxes.

![Cover: the Mail plugin, multiple inboxes, read like a chat](images/cover.webp)

- Every mailbox in one inbox, read like a chat
- Servers filled in for Gmail, iCloud, QQ Mail, NetEase, Tencent Exmail and Alibaba Mail
- A bot sorts new mail and drafts replies; only you can send

## Install

```sh
orca plugin install DuoWeiTree/mail-orca-plugin
```

In Orca: open Plugins, search for Mail, and install it. Either way, Orca shows the access the plugin asks for, and it runs only after you approve. On the command line, Orca prints the command that approves it.

Current version: **0.2.1**. Needs Orca 1.4.291 or later. The interface is in English and Chinese.

## First use

1. Open **邮件 Mail** in the right sidebar and press **Add mailbox**. A settings page opens in your browser.
2. Enter your address and an app password or authorization code. The page says where to get one for your provider. Press **Test connection**, then **Save mailbox**.
3. Go back to the panel, check the address and servers, and press **Add**. A mailbox is only added after this step.
4. Optional: press the mode button at the bottom left of the panel to choose Silent or Copilot.
5. Optional: on the settings page, press **Install** next to **AI skill** if you want AI tools to read mail and write drafts.

Enter passwords only on that settings page. Never paste them into a chat.

## A closer look

**Read mail like a conversation.** Everything you and one person have written to each other in a mailbox is one thread. Reply at the bottom.

![A conversation with one contact shown as chat bubbles, with a PDF attachment](images/conversation.webp)

**Several mailboxes at once.** Read them together or one at a time. Each has its own connection, password and status.

![Settings page listing three mailboxes, all connected, with the optional AI skill below them](images/accounts.webp)

**IMAP and SMTP.** For a provider that is not filled in for you, enter the servers yourself. **Test connection** checks both.

![Add-mailbox form with IMAP and SMTP hosts, ports and encryption, and a green "connected" result](images/imap-smtp.webp)

**Silent mode** is the default: mail is fetched on a schedule or when you ask, and nothing goes to a bot.

![Mode menu with Silent selected and fetch intervals from manual to one hour](images/silent.webp)

**Copilot mode** is off until you turn it on. Pick a bot and mailboxes; new mail is filtered and handed over in small batches. To draft replies, the bot needs the optional AI skill. Drafts wait in the panel for you.

![A bot summarising two new emails, next to the Mail panel showing the reply it drafted](images/copilot.webp)
*The bot's words in this picture were scripted for the demo.*

**English or Chinese.** The plugin follows Orca's language. Change it on the settings page under **语言 / Language**.

[More about the features](docs/details.md)

## Permissions, privacy and local data

- **Two permissions:** running its own program under your account, and keeping secrets (your mailbox passwords) in Orca's encrypted storage.
- **Local data:** settings, recent mail, drafts and logs are in `~/.mail-orca` on your computer. Passwords are not in that folder.
- **Connections:** your own mail servers (directly or through your system's HTTP proxy) and DNS. Remote images load only when you ask. No telemetry, no server of ours.
- **What AI sees:** in Silent mode nothing is sent to a bot. In Copilot mode the bot you picked, and so its AI provider, receives new mail from the mailboxes you ticked. AI tools that use the skill can search and read mail, save attachments and write drafts. They cannot send or delete mail and never see passwords.
- **The AI skill** is installed only when you press Install, or when an installer script has asked for it in `~/.mail-orca/ai-skill.json`. It goes into `~/.agents/skills` and, if you have `~/.claude`, `~/.claude/skills`. Removing, disabling or uninstalling takes it out again.
- **Remove everything:** press **Erase all local data** on the settings page and confirm in the panel, uninstall the plugin, then delete `~/.mail-orca`. Mail on your server is not touched.

[Full details](docs/details.md#permissions-privacy-and-local-data)

## Requirements and known limits

- On Linux, receiving mail and handing it to a bot were tried with real mailboxes. Everything else, including sending, was tested against local test mail servers. **macOS and Windows have not been tested.**
- Outlook, Hotmail and Microsoft 365 are not supported, because they require Microsoft sign-in.
- Most providers need IMAP/SMTP turned on and an app password instead of your normal password.
- Copilot mode takes up to 6 mailboxes, and needs an Orca bot on the same computer.
- Until the panel has been opened once, the status bar uses your system's language, because only the panel can read Orca's.
- If you change Orca's own language while the plugin follows it, restart Orca: an open panel is not told about the change.

## License

[MIT](LICENSE). Licenses of the bundled mail libraries are in [src/vendor/LICENSES.txt](src/vendor/LICENSES.txt).

## Development

The plugin runs straight from `src/`, with no build step. Only the bundled mail libraries are generated: [how to rebuild them](docs/details.md#development).
