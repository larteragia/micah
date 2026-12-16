//! IUTF8 on the pty line discipline.
//!
//! The kernel's ERASE deletes one BYTE unless IUTF8 is set. Without it,
//! Backspace after an accent leaves the leading `0xc3` behind and every
//! canonical-mode reader on the other side (`read`, `cat`, a password prompt,
//! a plain TUI) receives a broken UTF-8 sequence: `á` `BS` `x` reached the pty
//! as `c3 78`. VTE sets the flag, which is why gnome-terminal erases `á` whole
//! and Micah did not (measured 2026-08-25, card
//! docs/acentuacao-duplicada-no-terminal-linux-2026-08-25.md).
//!
//! Linux only, on purpose: the flag exists on the BSDs too, but this is the
//! platform where the defect was measured and where the fix can be proven.

#[cfg(target_os = "linux")]
use std::os::fd::RawFd;

/// Turn IUTF8 on for the pty behind `fd`. Idempotent.
#[cfg(target_os = "linux")]
pub fn enable_iutf8(fd: RawFd) -> std::io::Result<()> {
    // SAFETY: `fd` is the pty master, owned by the caller and open for the
    // whole call. `termios` is fully written by `tcgetattr` before it is read.
    unsafe {
        let mut settings: libc::termios = std::mem::zeroed();
        if libc::tcgetattr(fd, &mut settings) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        if settings.c_iflag & libc::IUTF8 != 0 {
            return Ok(());
        }
        settings.c_iflag |= libc::IUTF8;
        if libc::tcsetattr(fd, libc::TCSANOW, &settings) != 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
#[cfg(test)]
mod tests {
    use super::enable_iutf8;
    use portable_pty::{native_pty_system, PtySize};

    fn iutf8_is_set(fd: std::os::fd::RawFd) -> bool {
        unsafe {
            let mut settings: libc::termios = std::mem::zeroed();
            assert_eq!(libc::tcgetattr(fd, &mut settings), 0);
            settings.c_iflag & libc::IUTF8 != 0
        }
    }

    #[test]
    fn a_fresh_pty_gets_iutf8_and_stays_idempotent() {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");
        let fd = pair.master.as_raw_fd().expect("master fd");

        enable_iutf8(fd).expect("first call");
        assert!(iutf8_is_set(fd), "IUTF8 must be on after the first call");

        enable_iutf8(fd).expect("second call");
        assert!(iutf8_is_set(fd), "a second call must not clear it");
    }
}
