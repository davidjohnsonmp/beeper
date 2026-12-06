# Inbox

One window for every message: iMessage, Instagram, WhatsApp, X, Discord, Telegram and other chats (through Beeper), plus every email account in Apple Mail (InterPals alerts included).

## 1. Build it on GitHub

1. Create a new **private** repository on github.com (no README, no .gitignore).
2. Click **uploading an existing file**, drag in everything from this folder (including the hidden `.github` folder), and click **Commit changes**.
   - Finder hides `.github`. Press **⌘⇧.** in Finder to show it before dragging.
3. Open the **Actions** tab. The *Build Mac app* run takes about 5 minutes.
4. When it turns green, open **Releases** (right side of the repo page) and download:
   - `Inbox-Apple-Silicon.zip` for M1 or newer Macs
   - `Inbox-Intel.zip` for older Macs

Every later commit to `main` builds a new release automatically.

## 2. First launch

1. Unzip and drag **Inbox** into Applications.
2. Double-click it. macOS will say it can’t check the app, because it isn’t signed with a paid Apple developer certificate.
3. Open **System Settings → Privacy & Security**, scroll down, click **Open Anyway**, and confirm.

## 3. Connect chats (Beeper)

1. Install **Beeper Desktop** from beeper.com and sign in to the networks you want (iMessage, Instagram, WhatsApp, X, Discord…).
2. In Beeper: **Settings → Developers** → turn on **Beeper Desktop API**.
3. Click **+** next to **Approved connections**, turn on **Allow sensitive actions** (needed to send replies), and copy the token.
4. In Inbox: **⌘,** → paste the token → **Test connection** → **Save**.

Beeper Desktop must stay open (it can sit in the background).

## 4. Connect email (Apple Mail)

1. **System Settings → Privacy & Security → Full Disk Access** → **+** → choose Inbox → turn it on. Quit and reopen Inbox.
2. The first time you open or reply to an email, macOS asks whether Inbox may control Mail. Click **Allow**.

Without Full Disk Access, Inbox still works in basic mode by asking Mail directly, but shows only the last few days.

For InterPals, turn on email notifications for new messages in InterPals’ settings. They show up here labelled InterPals.

## Keyboard

| Keys | Action |
| --- | --- |
| ⌘K | Jump to any conversation |
| ⌘F | Search |
| ↑ / ↓ | Move through the list |
| ↵ | Send a chat message (⇧↵ for a new line) |
| ⌘↵ | Send an email reply |
| ⌘R | Refresh |
| ⌘, | Settings |

## Notes

- Closing the window keeps Inbox running in the Dock, so notifications and the unread badge keep working. Quit with ⌘Q.
- After installing a new build, macOS may ask for Full Disk Access again. Toggle Inbox off and on in that list.
- Your Beeper token is stored encrypted in your Mac’s Keychain. Nothing leaves your Mac except the messages you send.
- KakaoTalk isn’t included: Kakao offers no official way for other apps to read chats.
