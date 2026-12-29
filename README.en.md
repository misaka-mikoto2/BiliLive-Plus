# BiliLive Plus

[简体中文](README.md) · **English**

**Merge repeated chat messages on Bilibili Live and restore your preferred stream quality when you return to the tab.**

[Install the userscript](https://raw.githubusercontent.com/misaka-mikoto2/BiliLive-Plus/main/BiliLive-Plus.user.js) · [View source](BiliLive-Plus.user.js) · v0.8.0

## Get started

1. Install [Tampermonkey](https://www.tampermonkey.net/) in a desktop browser and allow it to run userscripts.
2. Follow the installation link above and confirm in Tampermonkey. If the browser shows the source code, paste it into a new userscript and save. Disable older scripts that do the same job.
3. Reload a Bilibili live stream. The panel appears in the bottom right. Click **Chat / Quality** to reopen it after collapsing it.

| Goal | Steps |
| --- | --- |
| Merge only identical messages | Click **Similar matches** to switch to **Exact matches**. Try this if distinct messages get grouped together. |
| Keep more copies of a message | Click **Keep more**. Each group starts with one visible message. Use **Keep fewer** to reduce the count. |
| Filter comments that scroll across the video | Click **Enable on-screen filter**. By default, the script filters only the chat feed. Filtering the video overlay may increase CPU usage. |
| Keep a stream quality | Choose a quality the stream offers. Click **Apply quality** to retry. |
| Pause filtering | Click **Pause**. The quality lock has its own switch. |

## Change the language

Use the menu at the top right of the panel to choose **English**, **简体中文** or **Auto**. Auto uses Simplified Chinese for Chinese browser locales and English for all others. The change takes effect immediately and persists across reloads. Press `Alt+Shift+Q` to toggle the panel.

Only the script controls change language. Chat messages and the player menu stay in their original language, and your quality selection stays the same.

## Scope and limits

The script runs on Bilibili Live and designated live event pages. It stores preferences in the current site's localStorage and keeps message groups in memory. It does not upload chat history.

Quality restoration uses the player controls and depends on your account, the stream and the page layout. The on-screen filter works on text elements it can identify. It cannot filter comments drawn on a canvas. Disable the script and reload to restore the original page.

Language switching, duplicate filtering, quality preferences, pausing and collapsing the panel were tested on a simulated stream page. Quality switching may vary by stream.

## Support

Star the repository or [report an issue](https://github.com/misaka-mikoto2/BiliLive-Plus/issues) with your browser version and steps to reproduce the problem. Hide account details, private messages, orders and private links before posting.

<!-- funding: reserved -->

## License

Installation for personal use is permitted. No other rights to use, modify or redistribute the script are granted.
