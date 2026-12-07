# Inbox

One Mac app for every message, with no outside service in the middle:

- **iMessage and SMS**: read directly from the Messages app on your Mac.
- **Email**: every account in Apple Mail (iCloud, Gmail, school…). InterPals alerts are labelled InterPals.
- **KakaoTalk**: read from KakaoTalk for Mac. Replies are sent from Inbox.
- **Instagram (several accounts), WhatsApp, InterPals, Messenger, Telegram, Discord, X, Slack, LinkedIn, Google Messages, Teams, Snapchat** and any other website: each runs as its real site in its own signed-in tab. New messages from them also land in the list.
- **Plans**: when a message mentions a plan ("Friday at 7pm", "내일 오후 3시에 만나"), Inbox suggests a Calendar event you can add in one click.
- **To-dos**: right-click any message to make it a to-do in Apple Reminders.
- **Priority people**: star someone. They stay on top, and you can choose to be notified only about them.

## 1. Build it on GitHub

1. Create a new **private** repository on github.com (no README, no .gitignore).
2. Click **uploading an existing file**, drag in everything from this folder (including the hidden `.github` folder), and click **Commit changes**. Finder hides `.github`, so press **⌘⇧.** in Finder to show it first.
3. Open the **Actions** tab. The *Build Mac app* run takes about 5 minutes.
4. When it turns green, open **Releases** and download `Inbox-Apple-Silicon.zip` (M1 or newer) or `Inbox-Intel.zip` (older Macs).

Every later commit to `main` builds a new release.

## 2. First launch

1. Unzip and drag **Inbox** into Applications.
2. Open it. macOS will say it can’t check the app, because it isn’t signed with a paid Apple developer certificate.
3. Go to **System Settings → Privacy & Security**, scroll down, click **Open Anyway**, and confirm.

## 3. Permissions (one time)

| Permission | Where | Why |
| --- | --- | --- |
| Full Disk Access | Privacy & Security → Full Disk Access → + → Inbox | Read Messages, Mail and KakaoTalk on this Mac |
| Accessibility | Privacy & Security → Accessibility → + → Inbox | Send KakaoTalk replies |
| Automation | Asked automatically the first time | Send through Messages and Mail, add to Calendar and Reminders |
| Notifications | Asked automatically | New-message alerts |

After turning on Full Disk Access, quit Inbox (⌘Q) and open it again. Settings (⌘,) has buttons that open each of these screens.

## 4. Website accounts

Inbox starts with **Instagram (Account 1)**, **Instagram (Account 2)**, **WhatsApp** and **InterPals**. Click each tile at the top of the sidebar and sign in once. Add or rename accounts in Settings → Website accounts.

- Each account keeps its own sign-in, so two Instagram accounts don’t interfere.
- Accounts keep running in the background so new messages reach the list. If an account isn’t needed, untick **On** to save memory.
- Clicking a website message in the list opens that tab, and usually that exact conversation.
- Google may refuse to sign in inside apps (Gmail, Google Chat). For Gmail, add your Google account to Apple Mail instead: **System Settings → Internet Accounts → Google → Mail**.

## 5. KakaoTalk

1. Install KakaoTalk for Mac from the App Store, open it and sign in.
2. Give Inbox Full Disk Access and Accessibility (see above). Keep KakaoTalk running.

The Apple Silicon build of Inbox already includes the kakaocli tool, so there’s nothing else to install. On an Intel Mac (or if Settings says kakaocli wasn’t found), install the full Xcode app from the App Store, then run `brew install silver-flight-group/tap/kakaocli` in Terminal.

Reading uses the copy of your chats that KakaoTalk already keeps on your Mac, so Kakao’s servers aren’t contacted. Sending types into the KakaoTalk window for you. Kakao doesn’t officially allow automated sending, so this carries a small risk to your account. You can switch sending off in Settings, and **Open KakaoTalk** is always available instead. Older history only appears for chats you’ve opened on the Mac.

## 6. Plans and to-dos

- **Plans** (⌘⇧E) lists events found in new messages. Click **Add to Calendar**, or **Edit first** to change the title, time or calendar.
- Suggestions for the conversation you’re in appear just above the message box.
- **To-dos** (⌘T) shows the open items in your Reminders list (default: “Inbox”). Type a to-do with a date in it (“Return forms Friday”) and the due date fills itself in.
- Right-click any message → **Add to Calendar…** or **Add as To-do…**. Select part of a message first to use just that part.

## Keyboard

| Keys | Action |
| --- | --- |
| ⌘K | Jump to any person, chat, email or account tab |
| ⌘F | Search |
| ⌘T | To-dos |
| ⌘⇧E | Plans found in messages |
| ↑ / ↓ | Move through the list |
| ↵ | Send a chat message (⇧↵ for a new line) |
| ⌘↵ | Send an email reply |
| ⌘R | Refresh |
| ⌘⇧R | Reload the current website tab |
| ⌘, | Settings |

## Notes

- Closing the window keeps Inbox running in the Dock, so notifications and the unread badge keep working. Quit with ⌘Q.
- After installing a new build, macOS may ask for permissions again. If something stops working, toggle Inbox off and on in Full Disk Access and Accessibility.
- Everything stays on your Mac. Sign-ins for website accounts are stored only inside Inbox.
- Website tabs only catch messages that arrive while Inbox is open. Older history stays in each site’s own tab.
