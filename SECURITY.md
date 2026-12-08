# Security policy

WorshipBeam runs in churches, often on a computer that is also streaming, and some of its features listen on the local network. Thank you for helping keep its users safe.

## Reporting a vulnerability

**Please do not report security problems in a public issue, discussion or pull request.**

Report them privately through GitHub instead:

1. Go to the **Security** tab of this repository.
2. Choose **Report a vulnerability**.
3. Fill in the form.

Only the maintainers can see the report. Please include:

- what the problem is and what an attacker could do with it
- the steps to reproduce it, or a proof of concept
- the WorshipBeam version and build number (shown in Settings) and your operating system
- any settings it depends on, such as the remote control being turned on

We will confirm that we received your report, keep you informed while we work on a fix, and tell you when it is released. Please give us a reasonable time to release a fix before you share details publicly. We are glad to credit you in the release notes, unless you would rather stay anonymous.

## Supported versions

Security fixes go into the latest release. The app updates itself from inside the app, so please check that a problem still happens in the latest version before you report it.

## What is in scope

Problems in this repository's code, for example:

- **The remote control.** It is a web server on the local network, protected by a PIN. Anything that lets someone on the network control the app, see its content or reach files without the PIN is in scope.
- **The OBS browser source.** It is a small web server for this computer, which can also be shared on the local network. Reaching files outside the media folder, or anything beyond the output page, is in scope.
- **Updates.** Anything that would make the app install an update that was not signed with the WorshipBeam update key.
- **Opening files.** Theme, slide and song files (`.wbtheme`, `.wbslide`, `.wbsongs`), Bible files (Zefania and OSIS XML), and songs imported from other apps. Running code, reading or writing files outside the app's data folder, or crashing the app with a crafted file are in scope.
- **The web search window.** It shows web pages (a DuckDuckGo search) with two buttons laid over them. A page that can reach the app, its files or its commands is in scope.
- **Downloads.** Bibles, songs from the online catalog and update information are downloaded and read by the app. A crafted download that runs code or reaches files is in scope.
- **Displayed content.** Song, Bible or other text that can run script in the app's windows.
- **Permissions.** A window that can use more of the app or the system than it should, or a way around the content security policy.

## What is not in scope

- Problems that need someone who already controls the computer or the user's account.
- Someone on the network guessing the remote's PIN at the slow pace the lockout allows. (A way around the lockout after wrong PINs is in scope.)
- Problems in Tauri, the system webview or other dependencies that are not caused by how WorshipBeam uses them. Please report those to their own projects.
- The worshipbeam.com website and online services, which are not part of this repository. You can still use the form above to report them, and we will pass them on.
