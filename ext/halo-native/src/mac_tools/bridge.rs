#![allow(dead_code)]

#[cfg(unix)]
unsafe extern "C" {
    pub(super) fn setpgid(pid: i32, pgid: i32) -> i32;
    pub(super) fn kill(pid: i32, sig: i32) -> i32;
}

