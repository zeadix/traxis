//! Narrow IPC for opening a panel manual in the user's default browser.
//! No URL, program, flags, recording path or query parameters come from IPC.

fn guide_url(panel: &str, locale: &str) -> Result<String, String> {
    let prefix = match locale {
        "en" => "",
        "zh" => "zh/",
        "de" => "de/",
        "fr" => "fr/",
        "ja" => "ja/",
        _ => return Err("Unsupported guide language".into()),
    };
    if panel.len() > 64
        || !panel.starts_with(|c: char| c.is_ascii_alphabetic())
        || !panel
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err("Invalid panel ID".into());
    }
    Ok(format!(
        "https://traxis.zeadix.com/docs/{prefix}guide/panels/{panel}.html?v={}",
        env!("CARGO_PKG_VERSION")
    ))
}

#[tauri::command]
pub async fn open_panel_guide(panel: String, locale: String) -> Result<(), String> {
    let url = guide_url(&panel, &locale)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        let mut command = std::process::Command::new("/usr/bin/open");
        #[cfg(target_os = "windows")]
        let mut command = {
            use std::os::windows::process::CommandExt;
            let mut command = std::process::Command::new("rundll32.exe");
            command
                .arg("url.dll,FileProtocolHandler")
                .creation_flags(0x08000000);
            command
        };
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let mut command = std::process::Command::new("xdg-open");
        // Keep the MCP stdio transport isolated from the browser process.
        let status = command
            .arg(url)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Could not open the guide".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::guide_url;

    #[test]
    fn urls_are_localized_and_pinned_to_the_app_version() {
        for locale in ["zh", "de", "fr", "ja", "en"] {
            let dir = if locale == "en" {
                String::new()
            } else {
                format!("{locale}/")
            };
            assert_eq!(
                guide_url("demoJointCurve", locale).unwrap(),
                format!(
                    "https://traxis.zeadix.com/docs/{dir}guide/panels/demoJointCurve.html?v={}",
                    env!("CARGO_PKG_VERSION")
                )
            );
        }
    }

    #[test]
    fn ipc_cannot_supply_an_arbitrary_url_or_arguments() {
        for invalid in [
            "",
            "../../other",
            "https://example.org",
            "-a",
            "x?y",
            "foo#bar",
            "x%2fy",
            "x&calc",
            "x\ny",
            "x y",
            "x\\y",
            &"x".repeat(65),
        ] {
            assert!(guide_url(invalid, "zh").is_err());
            assert!(guide_url("wall", invalid).is_err());
        }
    }
}
