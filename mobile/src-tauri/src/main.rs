// Lancement sur ordinateur (test rapide de l'interface mobile) ; sur téléphone, c'est `run()` qui sert de point d'entrée.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    claudio_mobile_lib::run()
}
