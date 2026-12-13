// What notify-attention shows and where: the toast text, the session's title, and the PowerShell that delivers it.

import { basename } from 'node:path';

export type HookInput = {
  hook_event_name?: string;
  cwd?: string;
  transcript_path?: string;
  message?: string;
  notification_type?: string;
};

export type Toast = { title: string; body: string; windowMarker: string };

/** The newest rename wins over the newest generated title. */
export function sessionTitle(transcript: string): string | undefined {
  let custom: string | undefined;
  let generated: string | undefined;
  for (const line of transcript.split('\n')) {
    if (line.includes('"custom-title"')) {
      custom = parseField(line, 'customTitle') ?? custom;
    } else if (line.includes('"ai-title"')) {
      generated = parseField(line, 'aiTitle') ?? generated;
    }
  }
  return custom ?? generated;
}

function parseField(line: string, field: string): string | undefined {
  try {
    const value: unknown = (JSON.parse(line) as Record<string, unknown>)[field];
    return typeof value === 'string' && value !== '' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Undefined for events that should not notify. */
export function toastFor(
  input: HookInput,
  transcript: string,
): Toast | undefined {
  const body = bodyFor(input);
  if (body === undefined) return undefined;
  const folder = input.cwd ? basename(input.cwd) : '';
  const title = sessionTitle(transcript);
  return {
    title: [folder, title].filter(Boolean).join(': ') || 'Claude Code',
    body,
    windowMarker: folder ? ` - ${folder} [` : '',
  };
}

function bodyFor(input: HookInput): string | undefined {
  if (input.hook_event_name === 'Stop') return 'Done';
  if (
    input.hook_event_name === 'Notification' &&
    input.notification_type === 'permission_prompt'
  ) {
    return input.message ?? 'Waiting for permission';
  }
  return undefined;
}

/** Takes its text from NA_TITLE, NA_BODY and NA_MARKER, and prints skipped-foreground, sent or sent-no-window. */
export const DELIVER_SCRIPT = String.raw`
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class NaWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)]
  public struct FLASHWINFO { public uint cbSize; public IntPtr hwnd; public uint dwFlags; public uint uCount; public uint dwTimeout; }
  [DllImport("user32.dll")] public static extern bool FlashWindowEx(ref FLASHWINFO f);
  public static List<IntPtr> Find(string marker) {
    var hits = new List<IntPtr>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, sb.Capacity);
      var title = sb.ToString();
      if (title.EndsWith("Visual Studio Code") && title.Contains(marker)) hits.Add(h);
      return true;
    }, IntPtr.Zero);
    return hits;
  }
  public static void Flash(IntPtr h) {
    var f = new FLASHWINFO();
    f.cbSize = (uint)Marshal.SizeOf(typeof(FLASHWINFO));
    f.hwnd = h;
    f.dwFlags = 2; // FLASHW_TRAY: VS Code draws its own title bar, so a caption flash shows nothing
    f.uCount = 5;
    FlashWindowEx(ref f);
  }
}
"@

$windows = @()
if ($env:NA_MARKER) { $windows = [NaWin]::Find($env:NA_MARKER) }
if ($windows -contains [NaWin]::GetForegroundWindow()) { Write-Output 'skipped-foreground'; exit 0 }

[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$title = [Security.SecurityElement]::Escape($env:NA_TITLE)
$body = [Security.SecurityElement]::Escape($env:NA_BODY)
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$title</text><text>$body</text></binding></visual></toast>")
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show([Windows.UI.Notifications.ToastNotification]::new($xml))

foreach ($w in $windows) { [NaWin]::Flash($w) }
if ($windows.Count -gt 0) { Write-Output 'sent' } else { Write-Output 'sent-no-window' }
`;
