# Account Settings

kraziTV has one account: the person who administers it. Account Settings
is where you change its name, picture, and password, where the TMDB key
lives, and where you choose what encodes your channels and whether kraziTV
looks for new files every day.

![Account Settings](images/account-settings.png)

## Your name and picture

**Change my name** sets the name shown on the logon screen. **Change my
picture** picks one of the built-in pictures, which also serves as the
Account Settings icon on the desktop.

## Your password

**Change my password** asks for the current password and the new one, at
least eight characters. Every other browser is logged out when you change
it; the one you are using stays logged in.

A browser stays logged in for thirty days of use. **Log Off** on the Start
menu logs that browser out right away.

### If you forget it

Run this on the computer kraziTV runs on. kraziTV can keep running.

```bash
# Docker
docker exec -it krazitv node apps/server/dist/reset-password.js

# From source, in the kraziTV folder
npm run reset-password
```

It asks for the new password twice, replaces the old one, and logs every
browser out. It needs a real terminal, which is why the Docker command has
`-it`, and if kraziTV happens to be writing at that moment it asks you to
try again.

## TMDB

The TMDB key that lets kraziTV recognize your shows and movies lives here,
under **Set up TMDB**. [Set up TMDB](Set-Up-TMDB) walks you through getting
a free key from TMDB and adding it.

## Video encoder

Turning your files into a TV channel is hard work, and a graphics chip can
take most of it off your processor. kraziTV looks for one each time it
starts. **Choose video encoder** shows what it found and lets you decide:

![Choose video encoder](images/video-encoder.png)

- **Automatic** uses the graphics chip when kraziTV found one that is fast
  enough, and the processor when it did not. The text beside it says which:

  | It says                                                                              | It means                                                                                                  |
  | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
  | **uses the graphics chip (VAAPI), found on this computer**                           | An AMD or Intel chip works. Intel chips have not been tested                                              |
  | **uses the NVIDIA graphics card (experimental), found on this computer**             | An NVIDIA card works. kraziTV has not been tested on one, so expect rough edges                           |
  | **the graphics chip found is too slow, so it uses the processor**                    | kraziTV can use the chip, but it cannot convert video fast enough to keep a channel playing               |
  | **no graphics chip found that can encode, so it uses the processor**                 | There is no chip, kraziTV cannot reach it, or it is too old                                               |
  | **the graphics chip kept failing, so it uses the processor until you test it again** | The chip failed three times in a row, so kraziTV stopped using it. Click **Test encoder** to try it again |
  | **checking for a graphics chip; uses the processor until then**                      | kraziTV just started and is still looking. This takes about ten seconds                                   |

- **Software only** always uses the processor. Choose it if the graphics
  chip's picture looks worse to you.

Click **Save**. The change applies from the next program on each channel, so
nothing you are watching is interrupted.

**Test encoder** looks again and tells you what it found, without changing
your choice. Use it after giving kraziTV access to a graphics chip. It takes
a few seconds and cannot run while a channel is on the air, because the test
would slow the channel down. If it says a channel is still running, stop
watching every channel, in Plex and in the TV program, wait a few seconds,
and click it again.

A fast enough graphics chip also adds larger sizes to
[the Broadcast tab](My-Channels#the-broadcast-tab).

## Looking for new files

kraziTV looks through your media folders once a day for files you added or
changed since the last scan. It only checks names, sizes, and dates, so it
takes little time, and it adds nothing by itself: [Media Library](Media-Library)
and Gregg in the tray say what is waiting, and you decide when to scan. The
first look comes five minutes after kraziTV starts.

Looking wakes drives that have gone to sleep. To let them sleep, choose **Look
for new files**, untick **Look for new files every day**, and click **Save**.
Media Library and Gregg then stop saying what is waiting. **Scan new files** in
Media Library still works, so you can add new files whenever you like.

Tick the box again and kraziTV looks right away. What it finds shows as soon as
it has finished, with no need to reload the page. That usually takes a few
seconds, but it can take several minutes when a drive is slow to answer. You can
close Account Settings while it looks.

---

**Next:** [How programming works](How-Programming-Works).
