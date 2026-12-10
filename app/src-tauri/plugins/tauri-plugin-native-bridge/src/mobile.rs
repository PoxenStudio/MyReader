use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::models::*;

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_native_bridge);

// initializes the Kotlin or Swift plugin classes
pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    #[allow(unused_variables)] api: PluginApi<R, C>,
) -> crate::Result<NativeBridge<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("com.mybooks.native_bridge", "NativeBridgePlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_native_bridge)?;
    #[cfg(target_env = "ohos")]
    let handle = OhosHandle(std::marker::PhantomData);
    Ok(NativeBridge(handle))
}

// No ArkTS-side counterpart exists yet (see document/HarmonyOS_适配可行性评估.md),
// so every call through this handle reports the platform as unsupported.
#[cfg(target_env = "ohos")]
pub struct OhosHandle<R: Runtime>(std::marker::PhantomData<fn() -> R>);

#[cfg(target_env = "ohos")]
impl<R: Runtime> OhosHandle<R> {
    pub fn run_mobile_plugin<T: DeserializeOwned, P: serde::Serialize>(
        &self,
        _command: &str,
        _payload: P,
    ) -> crate::Result<T> {
        Err(crate::Error::UnsupportedPlatformError)
    }
}

#[cfg(target_env = "ohos")]
type Handle<R> = OhosHandle<R>;
#[cfg(not(target_env = "ohos"))]
type Handle<R> = PluginHandle<R>;

/// Access to the native-bridge APIs.
pub struct NativeBridge<R: Runtime>(Handle<R>);

impl<R: Runtime> NativeBridge<R> {
    pub fn auth_with_safari(&self, payload: AuthRequest) -> crate::Result<AuthResponse> {
        self.0
            .run_mobile_plugin("auth_with_safari", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn auth_with_custom_tab(&self, payload: AuthRequest) -> crate::Result<AuthResponse> {
        self.0
            .run_mobile_plugin("auth_with_custom_tab", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn copy_uri_to_path(&self, payload: CopyURIRequest) -> crate::Result<CopyURIResponse> {
        self.0
            .run_mobile_plugin("copy_uri_to_path", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn save_image_to_gallery(
        &self,
        payload: SaveImageToGalleryRequest,
    ) -> crate::Result<SaveImageToGalleryResponse> {
        self.0
            .run_mobile_plugin("save_image_to_gallery", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn use_background_audio(&self, payload: UseBackgroundAudioRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("use_background_audio", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn set_text_selection_suppressed(
        &self,
        payload: SetTextSelectionSuppressedRequest,
    ) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("set_text_selection_suppressed", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn install_package(
        &self,
        payload: InstallPackageRequest,
    ) -> crate::Result<InstallPackageResponse> {
        self.0
            .run_mobile_plugin("install_package", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn set_system_ui_visibility(
        &self,
        payload: SetSystemUIVisibilityRequest,
    ) -> crate::Result<SetSystemUIVisibilityResponse> {
        self.0
            .run_mobile_plugin("set_system_ui_visibility", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn get_status_bar_height(&self) -> crate::Result<GetStatusBarHeightResponse> {
        self.0
            .run_mobile_plugin("get_status_bar_height", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn get_sys_fonts_list(&self) -> crate::Result<GetSysFontsListResponse> {
        self.0
            .run_mobile_plugin("get_sys_fonts_list", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn intercept_keys(&self, payload: InterceptKeysRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("intercept_keys", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn lock_screen_orientation(
        &self,
        payload: LockScreenOrientationRequest,
    ) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("lock_screen_orientation", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn iap_is_available(&self) -> crate::Result<IAPIsAvailableResponse> {
        self.0
            .run_mobile_plugin("iap_is_available", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn iap_initialize(
        &self,
        payload: IAPInitializeRequest,
    ) -> crate::Result<IAPInitializeResponse> {
        self.0
            .run_mobile_plugin("iap_initialize", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn iap_fetch_products(
        &self,
        payload: IAPFetchProductsRequest,
    ) -> crate::Result<IAPFetchProductsResponse> {
        self.0
            .run_mobile_plugin("iap_fetch_products", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn iap_purchase_product(
        &self,
        payload: IAPPurchaseProductRequest,
    ) -> crate::Result<IAPPurchaseProductResponse> {
        self.0
            .run_mobile_plugin("iap_purchase_product", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn iap_restore_purchases(&self) -> crate::Result<IAPRestorePurchasesResponse> {
        self.0
            .run_mobile_plugin("iap_restore_purchases", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn get_system_color_scheme(&self) -> crate::Result<GetSystemColorSchemeResponse> {
        self.0
            .run_mobile_plugin("get_system_color_scheme", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn get_safe_area_insets(&self) -> crate::Result<GetSafeAreaInsetsResponse> {
        self.0
            .run_mobile_plugin("get_safe_area_insets", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn get_screen_brightness(&self) -> crate::Result<GetScreenBrightnessResponse> {
        self.0
            .run_mobile_plugin("get_screen_brightness", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn set_screen_brightness(
        &self,
        payload: SetScreenBrightnessRequest,
    ) -> crate::Result<SetScreenBrightnessResponse> {
        self.0
            .run_mobile_plugin("set_screen_brightness", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn get_external_sdcard_path(&self) -> crate::Result<GetExternalSDCardPathResponse> {
        self.0
            .run_mobile_plugin("get_external_sdcard_path", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn open_external_url(
        &self,
        payload: OpenExternalUrlRequest,
    ) -> crate::Result<OpenExternalUrlResponse> {
        self.0
            .run_mobile_plugin("open_external_url", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn show_lookup_popover(
        &self,
        payload: ShowLookupPopoverRequest,
    ) -> crate::Result<ShowLookupPopoverResponse> {
        self.0
            .run_mobile_plugin("show_lookup_popover", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    /// Prompt the user to pick a folder through the platform's native picker.
    ///
    /// Async on every platform: HarmonyOS has to await the ArkTS
    /// `DocumentViewPicker` promise, while iOS/Android keep blocking on the
    /// native plugin response inside the async command handler.
    pub async fn select_directory(&self) -> crate::Result<SelectDirectoryResponse> {
        #[cfg(not(target_env = "ohos"))]
        {
            self.0
                .run_mobile_plugin("select_directory", ())
                .map_err(Into::into)
        }
        // HarmonyOS has no ArkTS plugin counterpart to dispatch this to
        // (`OhosHandle::run_mobile_plugin` has nothing to talk to), so the
        // folder picker goes straight to the callback that `EntryAbility`
        // registered through the `initOhosPicker` napi export — see
        // `ohos_picker`.
        #[cfg(target_env = "ohos")]
        {
            let path = crate::ohos_picker::pick_directory()
                .await
                .map_err(|err| crate::Error::NativeBridgeError(err.reason.clone()))?;
            Ok(SelectDirectoryResponse {
                cancelled: Some(path.is_none()),
                uri: None,
                path,
                error: None,
            })
        }
    }

    /// Prompt the user to pick one or more files.
    ///
    /// HarmonyOS only: iOS/Android keep using Tauri's dialog plugin for this
    /// (it isn't compiled for OHOS, which has no ArkTS counterpart either).
    /// `extensions` are lower-case extensions without the leading dot and are
    /// forwarded to the picker as suffix filters.
    pub async fn select_files(
        &self,
        extensions: Vec<String>,
    ) -> crate::Result<SelectFilesResponse> {
        #[cfg(not(target_env = "ohos"))]
        {
            let _ = extensions;
            Err(crate::Error::UnsupportedPlatformError)
        }
        // See the note above: the picker comes from `EntryAbility`, not from an
        // ArkTS plugin — see `ohos_picker`.
        #[cfg(target_env = "ohos")]
        {
            let suffixes: Vec<String> = extensions
                .iter()
                .map(|ext| format!(".{}", ext.trim_start_matches('.').to_lowercase()))
                .collect();
            let paths = crate::ohos_picker::pick_files(suffixes)
                .await
                .map_err(|err| crate::Error::NativeBridgeError(err.reason.clone()))?;
            Ok(SelectFilesResponse {
                cancelled: Some(paths.is_empty()),
                paths,
                error: None,
            })
        }
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn get_storefront_region_code(&self) -> crate::Result<GetStorefrontRegionCodeResponse> {
        self.0
            .run_mobile_plugin("get_storefront_region_code", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn request_manage_storage_permission(
        &self,
    ) -> crate::Result<RequestManageStoragePermissionResponse> {
        self.0
            .run_mobile_plugin("request_manage_storage_permission", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn set_sync_passphrase(
        &self,
        payload: SetSyncPassphraseRequest,
    ) -> crate::Result<SyncPassphraseResponse> {
        self.0
            .run_mobile_plugin("set_sync_passphrase", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn get_sync_passphrase(&self) -> crate::Result<GetSyncPassphraseResponse> {
        self.0
            .run_mobile_plugin("get_sync_passphrase", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn clear_sync_passphrase(&self) -> crate::Result<SyncPassphraseResponse> {
        self.0
            .run_mobile_plugin("clear_sync_passphrase", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn is_sync_keychain_available(&self) -> crate::Result<SyncKeychainAvailableResponse> {
        self.0
            .run_mobile_plugin("is_sync_keychain_available", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn set_secure_item(
        &self,
        payload: SetSecureItemRequest,
    ) -> crate::Result<SecureItemResponse> {
        self.0
            .run_mobile_plugin("set_secure_item", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn get_secure_item(
        &self,
        payload: GetSecureItemRequest,
    ) -> crate::Result<GetSecureItemResponse> {
        self.0
            .run_mobile_plugin("get_secure_item", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn clear_secure_item(
        &self,
        payload: GetSecureItemRequest,
    ) -> crate::Result<SecureItemResponse> {
        self.0
            .run_mobile_plugin("clear_secure_item", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn refresh_eink_screen(&self) -> crate::Result<RefreshEinkScreenResponse> {
        self.0
            .run_mobile_plugin("refresh_eink_screen", ())
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    /// Open a full-screen `WKWebView` / `WebView` over the main app,
    /// navigate to `payload.url` with a real Chrome UA, wait for load
    /// + settle, then return `document.documentElement.outerHTML`. The
    /// overlay UX (loading spinner, theme-matched backdrop, localized
    /// labels) is driven by the same fields the desktop `clip_url`
    /// command consumes — see `clip_url.rs` for the canonical struct.
    pub fn clip_url(&self, payload: ClipUrlRequest) -> crate::Result<ClipUrlResponse> {
        self.0
            .run_mobile_plugin("clip_url", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    pub fn update_reading_widget(&self, payload: UpdateReadingWidgetRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("update_reading_widget", payload)
            .map_err(Into::into)
    }
}

impl<R: Runtime> NativeBridge<R> {
    /// Snapshot a region of the webview as PNG bytes for the mesh
    /// page-curl texture (#555). The Swift (WKWebView takeSnapshot) or
    /// Kotlin (PixelCopy) side resolves JSON, so the image arrives
    /// base64-encoded and is decoded here; the JS-facing command then
    /// returns it binary.
    pub fn capture_webview_region(
        &self,
        _window: &tauri::WebviewWindow<R>,
        payload: CaptureWebviewRegionRequest,
    ) -> crate::Result<Vec<u8>> {
        use base64::Engine as _;
        let response: CaptureWebviewRegionResponse = self
            .0
            .run_mobile_plugin("capture_webview_region", payload)?;
        base64::engine::general_purpose::STANDARD
            .decode(response.data)
            .map_err(|e| crate::Error::NativeBridgeError(format!("invalid base64 PNG: {e}")))
    }
}

/// Android-only: attach/detach the NAS popup's floating native close button
/// — see the doc comment on `AttachNasCloseButtonRequest`.
#[cfg(target_os = "android")]
impl<R: Runtime> NativeBridge<R> {
    pub fn attach_nas_close_button(&self, payload: AttachNasCloseButtonRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("attach_nas_close_button", payload)
            .map_err(Into::into)
    }

    pub fn detach_nas_close_button(&self) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("detach_nas_close_button", ())
            .map_err(Into::into)
    }
}

/// Android-only: `wry`'s `cookies_for_url` is unimplemented on Android (always
/// returns empty), so we read Android's app-wide `android.webkit.CookieManager`
/// instead — see the doc comment on the top-level `get_webview_cookies` command.
#[cfg(target_os = "android")]
impl<R: Runtime> NativeBridge<R> {
    pub fn get_webview_cookies_android(
        &self,
        payload: GetWebviewCookiesRequest,
    ) -> crate::Result<GetWebviewCookiesResponse> {
        // `CookieManager.getCookie(url)` has no per-cookie `Domain` API, so
        // we can't tell host-only cookies from domain cookies like desktop
        // does. Tagging every entry with `domain: Some(login_host)` keeps
        // the old (pre-domain-aware) behavior on this platform: replay to
        // the login host and any of its subdomains, rather than risk
        // dropping cookies a stricter host-only interpretation would exclude.
        let login_host = tauri::Url::parse(&payload.url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string));
        let raw: RawCookieHeaderResponse =
            self.0.run_mobile_plugin("get_webview_cookies", payload)?;
        let cookies = raw
            .cookie_header
            .split(';')
            .filter_map(|pair| {
                let (name, value) = pair.trim().split_once('=')?;
                Some(NasCookieEntry {
                    name: name.to_string(),
                    value: value.to_string(),
                    domain: login_host.clone(),
                })
            })
            .collect();
        Ok(GetWebviewCookiesResponse { cookies })
    }
}
