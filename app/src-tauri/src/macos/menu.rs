use crate::allow_file_in_scopes;
use std::path::PathBuf;
use tauri::menu::MenuEvent;
use tauri::menu::{MenuItemBuilder, SubmenuBuilder, HELP_SUBMENU_ID};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

#[derive(Clone, serde::Serialize)]
#[allow(dead_code)]
struct OpenFilesPayload {
    files: Vec<String>,
}

pub fn setup_macos_menu(app: &AppHandle) -> tauri::Result<()> {
    let global_menu = app.menu().unwrap();

    if let Some(item) = global_menu.get(HELP_SUBMENU_ID) {
        global_menu.remove(&item)?;
    }

    if let Some(app_submenu) = global_menu.items()?.first().and_then(|item| item.as_submenu()) {
        if let Some(about_item) = app_submenu
            .items()?
            .into_iter()
            .find(|item| {
                item.as_predefined_menuitem()
                    .and_then(|p| p.text().ok())
                    .is_some_and(|text| text.starts_with("About "))
            })
        {
            app_submenu.remove(&about_item)?;
            let about_item = MenuItemBuilder::new(format!("About {}", app.package_info().name))
                .id("about")
                .build(app)?;
            app_submenu.insert(&about_item, 0)?;
        }
    }

    let open_item = MenuItemBuilder::new("Open...")
        .id("open_file")
        .accelerator("Cmd+O")
        .build(app)?;

    if let Some(file_menu) = global_menu.items()?.iter().find(|item| {
        if let Some(submenu) = item.as_submenu() {
            submenu.text().ok().as_deref() == Some("File")
        } else {
            false
        }
    }) {
        if let Some(file_submenu) = file_menu.as_submenu() {
            file_submenu.insert(&open_item, 0)?;
        }
    }

    global_menu.append(
        &SubmenuBuilder::new(app, "Help")
            .text("privacy_policy", "Privacy Policy")
            .separator()
            .text("report_issue", "Report An Issue...")
            .text("myreader_help", "MyReader Help")
            .build()?,
    )?;

    app.on_menu_event(|app, event| {
        handle_menu_event(app, &event);
    });

    Ok(())
}

pub fn handle_menu_event(app: &AppHandle, event: &MenuEvent) {
    let opener = app.opener();
    if event.id() == "open_file" {
        handle_open_file(app);
    } else if event.id() == "about" {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        let _ = app.emit("open-about-dialog", ());
    } else if event.id() == "privacy_policy" {
        let _ = opener.open_url("https://mybooks.top/privacy-policy.html", None::<&str>);
    } else if event.id() == "report_issue" {
        let _ = opener.open_url("https://github.com/poxenstudio/myreader/issues", None::<&str>);
    } else if event.id() == "myreader_help" {
        let _ = opener.open_url("https://mybooks.top", None::<&str>);
    }
}

fn handle_open_file(app: &AppHandle) {
    use tauri_plugin_dialog::DialogExt;

    let app_handle = app.clone();

    app.dialog()
        .file()
        .add_filter(
            "Files",
            &["epub", "pdf", "mobi", "azw", "azw3", "fb2", "cbz", "txt"],
        )
        .pick_file(move |file_path| {
            if let Some(path) = file_path {
                let payload = OpenFilesPayload {
                    files: vec![path.to_string()],
                };
                allow_file_in_scopes(&app_handle, vec![PathBuf::from(path.to_string())]);
                let _ = app_handle.emit("open-files", payload);
            }
        });
}
