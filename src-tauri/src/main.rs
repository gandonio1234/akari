#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // On modern WebKitGTK (2.46+) + NVIDIA 560+ / Wayland, hardware DMA-BUF rendering is far smoother
    // than forcing CPU software compositing. Users on older/broken drivers can opt into safe fallback
    // via `AKARI_SAFE_RENDER=1` (or by setting `WEBKIT_DISABLE_DMABUF_RENDERER=1` explicitly).
    #[cfg(target_os = "linux")]
    {
        // Fix green-screen video frames on WebKitGTK 2.54+ + GStreamer 1.28 + NVIDIA Wayland/Hyprland:
        // disabling GStreamer's GL video sink routes decoded frames through the color-accurate CPU/compositor
        // path while keeping full GPU DMA-BUF acceleration for the 144Hz UI!
        if std::env::var_os("WEBKIT_GST_DISABLE_GL_SINK").is_none() {
            // SAFETY: invoked at process startup before any threads or GTK are initialized.
            unsafe {
                std::env::set_var("WEBKIT_GST_DISABLE_GL_SINK", "1");
            }
        }
        let safe_render = std::env::var("AKARI_SAFE_RENDER")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        if safe_render && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            // SAFETY: invoked at process startup before any threads or GTK are initialized.
            unsafe {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            }
        }
    }

    anime_launcher_lib::run();
}
