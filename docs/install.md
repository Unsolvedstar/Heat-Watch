# Installing Heat Watch at a mine

For whoever looks after the computer and the network. Using it is described in the [guide for supervisors](../README.md).

> **Install it on a spare computer first.** The steps of the installer were tested one at a time on Windows 11, without changing
> Windows itself. The whole installation, with an administrator's permission, has not been run yet, and no real phone has
> used the certificate.

## What you need

| | |
|---|---|
| **A computer** | Windows 10 or 11, 64-bit, that is always on. An ordinary office computer is enough: with 200 workers Heat Watch used 250 MB of memory |
| **Its place** | Where somebody always sees and hears it, with a loudspeaker. A second screen on the wall helps |
| **An administrator** | Once, to install it |
| **The network** | Phones must be able to reach this computer on TCP port 8443. The internet is not needed |
| **Phones and straps** | See [what to buy](wearables.md) |

## Install it

1. Copy the zip file to the computer. Right-click it, choose **Extract All**, and open the new folder.
2. Double-click **Install Heat Watch**, press Enter, and let Windows ask an administrator.
3. Heat Watch opens. Choose **Set up** and follow the first steps there.

If Windows says that it protected your computer, choose **More info**, then **Run anyway**. The files are not signed. To make
sure that the zip file is the one you were meant to get, compare its number with the one its maker gives you:
`certutil -hashfile "Heat Watch 3.0.0.zip" SHA256`

**If nothing may be installed**, double-click **Start Heat Watch** and leave its window open. Heat Watch then runs as long as
that window does. An administrator still has to open port 8443 for the phones.

## What it changes on the computer

| What | Where |
|---|---|
| The program, with its own copy of Node.js | `C:\Program Files\Heat Watch` |
| Crew list, shifts, settings and log. Only administrators and Heat Watch can read them | `C:\ProgramData\Heat Watch` |
| A scheduled task that starts it with Windows, before anyone signs in, and again within a minute if it stops | Task Scheduler, **Heat Watch** |
| A firewall rule: port 8443, for this program only, not on public networks | Windows Defender Firewall, **Heat Watch** |
| Icons. The dashboard also opens when someone signs in | Desktop and Start menu |

It runs as LOCAL SERVICE, an account of Windows that has few rights and cannot sign in to other computers. The dashboard is on port
8080, or the next free one, and only this computer can reach it. Phones and other computers use 8443, always encrypted.

**To see every command first**, without changing anything: click in the address bar of the folder, type `cmd`, press Enter, and
type `"Install Heat Watch.cmd" --show`

## The network

1. **Give the computer a fixed address**, or better, a name that phones on the mine's Wi-Fi can look up. Enter the name in
   **Set up**, under **Phones and other screens**, before you prepare the phones. If the address changes and there is no name,
   every phone needs a new code.
2. **Let the Wi-Fi reach it.** Many access points keep devices apart ("client isolation" or "guest network"). Phones must get
   through to this computer on TCP port 8443.
3. **Check it** with a phone: open `https://ADDRESS:8443/check.html`, with the address or name of the computer. The page says
   what works on that phone and what does not.

Only **alerts on a locked phone** need the internet. They are off until someone switches them on. This computer then sends
to `ntfy.sh`, or to a server of your own, over HTTPS.

## The phones

Heat Watch makes its own certificate, because a computer inside a mine cannot easily get a public one. Each phone has to be
told once to trust it. Without that it warns that the connection is not private, asks again about once a week, and cannot
open the worker's page without signal.

- **By hand:** in **Set up**, choose **Prepare a phone** and scan the code with that phone. The page that opens gives the steps for
  Android and iPhone. Compare the fingerprint on the phone with the one in **Set up**, under **This computer**.
- **With your phone management (MDM):** download the certificate from `https://ADDRESS:8443/heat-watch.crt` and send it to
  the phones as a trusted root certificate. Also allow Chrome to use nearby devices, stop battery saving from closing it, and
  let the screen stay on.
- **With a certificate of your own**, if your phones already trust the mine's authority: use `--phone-cert` and `--phone-key`
  in the [settings](#settings-for-administrators).

The certificate lasts ten years. What it signs is only valid for this computer's name and for private addresses, such as
those that begin with 10 or 192.168. So it cannot be misused to imitate a bank or another website.

## Who can open it

- **On this computer:** everyone who can sign in to it. They can do everything except read somebody's health records over many
  shifts, which needs an invitation of its own. To allow only one Windows group, install it with `"Install Heat Watch.cmd" --for "MINE\Control room"`
- **On other devices:** only people who are invited in **Set up**, under **Who may open Heat Watch**, each with a link of their
  own. It works for a year and can be taken away at any time.

The files hold health information. Switch on BitLocker, and lock the screen when nobody is there. Heat Watch goes on then, and the
alarm should still sound. Try that once on your computer.

## Keep a second copy

Everything is on one disk. In **Set up**, under **This computer**, enter a folder on **another disk of this computer**, such as a
USB disk. Heat Watch writes everything there too, and warns when it cannot. A folder on the network does not work, because
the account it runs as cannot sign in to other computers. Your own backup program may copy `C:\ProgramData\Heat Watch`
at any time, also while Heat Watch runs.

**When the computer breaks, or you move to a new one:**

1. Connect the disk with the second copy to the new computer.
2. In the extracted folder, open a command window as above and type `"Install Heat Watch.cmd" --data "D:\Heat Watch copy"`
3. Give the new computer the name or address of the old one. The phones then carry on, because the certificate came along.
4. Choose the folder for the second copy again if the disk has another letter now.

## Settings for administrators

Most settings are in **Set up**. The others go into a text file that you make: `C:\ProgramData\Heat Watch\settings.json`

```json
{
  "options": ["--thresholds", "C:\\ProgramData\\Heat Watch\\approved.json"],
  "environment": { "HEAT_JOURNAL_KEY": "a long sentence that only you know" }
}
```

| | |
|---|---|
| `--thresholds` | Stricter limits, approved by your occupational medical practitioner (there is an example in the folder `examples` of the program) |
| `--phone-cert`, `--phone-key` | A certificate of your own for the phones (PEM files) |
| `HEAT_JOURNAL_KEY` | Encrypts the crew list and all shifts from now on. **Without it nobody can read them again**, so keep it somewhere else too |

All other options are in the [technical guide](technical.md#starting-it).

1. Close the shift in Heat Watch first. With one going on, it does not start with other limits or a new key.
2. Save the file. Every `\` in it is written twice.
3. Restart the computer, or type `schtasks /end /tn "Heat Watch"` in a command window as administrator. It is back within a minute.
4. Look at the end of `C:\ProgramData\Heat Watch\log.txt`. If the file has a mistake, Heat Watch does not start, and says so there.

## Looking after it

| | |
|---|---|
| **Windows updates** | While the computer restarts, nobody is monitored. Set the active hours of Windows to your shifts, and restart it between them |
| **Sleep** | Heat Watch keeps the computer awake while it runs, but a laptop sleeps when its lid is closed |
| **Clock** | Shifts are written down with the time of this computer. Let Windows set it automatically |
| **Disk** | A shift of 8 hours with 200 workers takes 30 MB. Heat Watch warns when less than 500 MB is left |
| **Virus scanner, AppLocker** | If one stops it, allow `C:\Program Files\Heat Watch\node.exe`. It is Node.js, signed by the OpenJS Foundation |
| **Your monitoring system** | `http://127.0.0.1:8080/healthz` answers 200, or 503 when something is wrong. It says nothing about workers |

**To update**, extract the new zip file and double-click **Install Heat Watch** in it. Crew lists, shifts, phones and settings stay.
Do it between shifts, because the monitoring stops for a moment.

**To remove it**, use **Installed apps** in the settings of Windows. The crew list and shifts stay in `C:\ProgramData\Heat Watch`.
Once the mine no longer needs them, an administrator deletes that folder and the second copy. Take the certificate off the phones
as well.

**With your software distribution**, run these as administrator or as SYSTEM:

| | |
|---|---|
| Install or update | `"Install Heat Watch.cmd" --quiet` |
| Remove | `"C:\Program Files\Heat Watch\node.exe" "C:\Program Files\Heat Watch\scripts\install.js" --remove --quiet` |
| Result | 0 done, 2 nothing was changed, 3 it failed, 5 it needs an administrator |

## If it does not work

| What you see | What to do |
|---|---|
| "It is installed but does not answer yet" | Read the end of `C:\ProgramData\Heat Watch\log.txt`. Often another program uses the port |
| **Heat Watch is not running** instead of the dashboard | Restart the computer. If that does not help, read the log, and look at the task **Heat Watch** in Task Scheduler |
| No phone can connect | 1. Is **Let phones connect** switched on in **Set up**? 2. Is the phone on the right Wi-Fi? 3. Does Windows call the network private? 4. From another computer, type `Test-NetConnection ADDRESS -Port 8443` in PowerShell. If that fails, a firewall is in the way: company rules can overrule the one Heat Watch made |
| A phone warns that the connection is not private | It has not been prepared, or the computer has a new address or name |
| **The second copy is not being written** | Connect the disk again. Heat Watch goes on by itself within ten minutes |
