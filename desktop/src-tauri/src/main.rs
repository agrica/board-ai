// No console window in release builds; debug builds keep it for the logs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod autostart;
mod board;
mod launch;
mod server;
mod settings;
mod updater;
mod widgets;

fn main() {
    app::run();
}
