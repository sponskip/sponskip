# Chrome Web Store listing

Copy each block into the matching field of the Developer Dashboard. Images are in `docs/store/`.

## Store listing tab

**Title and summary** come from `manifest.json`: "Sponskip" and "Jumps past sponsor reads in YouTube videos. Free, no account, no ads."

**Description**

```text
Sponskip jumps past the sponsor reads in YouTube videos, so a three-hour podcast stays a conversation.

HOW IT WORKS
1. Open a video. Sponskip asks SponsorBlock, a free public database, whether people have marked any sponsor reads in it.
2. If nobody has, Sponskip looks for likely sponsor reads in the video's captions, on your computer.
3. When playback reaches a sponsor read, it jumps to the end of it.

WHAT YOU GET
- A list of every sponsor read found, with start and end times
- A short note on the video each time it skips
- A count on the toolbar icon
- Separate switches for skipping, the note, the count and an optional chime
- Totals for the sponsor reads found, by channel
- Light and dark

WHAT IT GETS WRONG
Sponskip works best on videos people have already marked. The caption check is a backup and misses many sponsor reads. Timing can be a few seconds off. If it skips something you want to hear, turn off auto-skip and rewind. It does not block YouTube's own ads.

WHAT LEAVES YOUR BROWSER
The ID of the YouTube video you open is sent to SponsorBlock (sponsor.ajay.app) to look up sponsor times. Your settings, saved times and totals stay on your computer. Sponskip has no server, no account, no ads and no analytics.

Uses SponsorBlock data licensed under CC BY-NC-SA 4.0 from https://sponsor.ajay.app/. Sponskip is not affiliated with SponsorBlock, YouTube or Google.
```

**Category:** Entertainment. **Language:** English (United States).

| Image | File |
| --- | --- |
| Store icon, 128x128 | `icons/icon128.png` |
| Screenshots, 1280x800 | `docs/store/screenshot-1.png` to `screenshot-4.png`, in order |
| Small promo tile, 440x280 | `docs/store/tile-440x280.png` |
| Marquee, 1400x560 | `docs/store/marquee-1400x560.png` |

**Homepage URL:** `https://sponskip.com`. **Support URL:** `https://github.com/sponskip/sponskip/issues`. **Mature content:** no.

## Privacy tab

**Single purpose**

```text
Skip sponsor reads and self-promotion segments in YouTube videos.
```

**storage justification**

```text
Saves the user's settings, sponsor timestamps for videos they have opened so they are not requested again each time, and totals of sponsor reads found. Everything is kept in chrome.storage.local on the user's device.
```

**Host permission justification**

```text
https://www.youtube.com/* is needed to read the current video's ID, captions and channel name, and to move the video past a sponsor read. https://sponsor.ajay.app/* is needed to ask the public SponsorBlock API for sponsor timestamps for the current video ID. No other sites are accessed.
```

**Remote code:** No, I am not using remote code. (Every script is in the package. SponsorBlock returns timestamps as JSON, never code.)

**Data usage:** tick **Web history**, because the ID of the video being watched is sent to SponsorBlock. Leave the others unticked: captions and the channel name are read on the device and are not sent anywhere.

**Certifications:** all three are true of the code. Blake makes these statements himself.

**Privacy policy URL:** `https://sponskip.com/privacy.html`

## Test instructions tab

```text
No account is needed.
1. Open https://www.youtube.com/watch?v=P6OZG0k3w_U and start playback.
2. The toolbar icon shows a count of the sponsor reads found.
3. Move to 10:20 and keep playing. At 10:26 the video jumps to 12:53 and a yellow note says how much was skipped.
4. Click the toolbar icon to see the list, or Settings to turn features on and off.
```

## Distribution tab

Free, public, all regions.
