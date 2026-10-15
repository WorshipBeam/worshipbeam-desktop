// Release builds on Windows are a window app; without this Windows also opens a terminal.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    worshipbeam_presenter_lib::run()
}
