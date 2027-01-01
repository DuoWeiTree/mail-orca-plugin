# Mail (邮件) for Orca: details

English | [简体中文](details.zh-CN.md) | [Back to the README](../README.md)

## Several mailboxes at once

Sign in to as many mailboxes as you need. Read them together in one inbox, where every row is tagged with its mailbox, or switch to a single one. Each mailbox has its own connection, password and status.

## Works with IMAP and SMTP

Mail is received over IMAP and sent over SMTP. Type your address and the servers are filled in for QQ Mail, NetEase (163 / 126 / yeah.net), NetEase Enterprise, Tencent Exmail, Alibaba Mail, DingTalk Mail, iCloud and Gmail. For any other provider, enter the IMAP and SMTP hosts yourself. "Test connection" checks both before you save.

## Modes

### Silent mode

The default. Mail is fetched every 15 minutes, or every 5, 30 or 60 minutes, or only when you press the refresh button. Nothing is handed to a bot.

### Copilot mode

Pick a bot and the mailboxes that take part. New mail is fetched as it arrives, bulk mail and automatic notices are filtered out, and the rest goes to the bot in small batches. With the AI skill installed, the bot can prepare a reply. The draft waits in the panel until you have read it and pressed Send yourself.

## Read mail like a conversation

Everything you and one person have written to each other in a mailbox is shown as a single thread: their mail on the left, yours on the right, attachments in place. Reply from the box at the bottom.

You can also search, filter by unread, attachment, date or sender, forward, move mail to the trash and back, and open the original HTML version of an email. Scripts in it never run, and remote images load only when you ask.

## English and Chinese

The plugin follows Orca's interface language: Chinese if Orca is in Chinese, English otherwise. To choose one yourself, open the settings page and find **语言 / Language** below your mailboxes: **跟随 Orca / Follow Orca**, **中文** or **English**. That change is immediate. It covers the panel, the settings page, the status bar and the messages written to your bot. Your mail is never translated.

## Permissions, privacy and local data

**Where your data is.** Everything is in `~/.mail-orca` on your computer: settings, a copy of recent mail (the last 90 days, up to 2,000 messages per folder), drafts and logs. Passwords are not in that folder; Orca's encrypted storage keeps them. If that storage is not available, passwords stay in memory only and you enter them again after a restart.

**What it connects to.** Your own mail servers, directly or through your system's HTTP proxy, and DNS to find the servers for your address. The settings page is served from your own computer (`127.0.0.1`). Remote images in an email are fetched only when you press the button to load them. There is no telemetry and no server of ours.

**What AI sees.** In Silent mode nothing is sent to a bot. In Copilot mode the bot you picked receives new mail from the mailboxes you ticked, so its AI provider processes that text. AI tools that use the skill can list, search and read mail, save attachments to your downloads folder and write drafts. They cannot send or delete mail, and they never see passwords.

**The AI skill is optional.** Nothing is installed until you press Install. It then puts a link (or a copy, where links are not allowed) here:

- `~/.agents/skills/orca-mail`
- `~/.claude/skills/orca-mail`, only if `~/.claude` already exists

If something else already has that name, it is left alone. **Remove** deletes both, and so does disabling or uninstalling the plugin. Your choice is stored in `~/.mail-orca/ai-skill.json` as `{"install": true}` or `{"install": false}`. An installer script can write that file before Orca starts instead of pressing the button.

> Upgrading from 0.1.3 or earlier: those versions installed the skill without asking. After the upgrade it is gone; press Install once if you want it back.

**Remove everything.** On the settings page press **Erase all local data** and confirm in the panel. Uninstall the plugin, then delete `~/.mail-orca`. Mail on your mail server is not touched.

## Development

The plugin runs straight from `src/`, with no build step. The one generated file is `src/vendor/mail.mjs`, which bundles [imapflow](https://github.com/postalsys/imapflow) and [nodemailer](https://github.com/nodemailer/nodemailer). It is not minified beyond whitespace and syntax, and names are kept. To rebuild it from the locked versions, with Node 22 or later:

```sh
npm ci
npm run vendor
git diff --stat src/vendor   # no output: the result is identical
```

The script is `dev/build-vendor.mjs`, its entry `dev/vendor-entry.mjs`. `dev/pino-stub.mjs` replaces a logging library the plugin does not use.
