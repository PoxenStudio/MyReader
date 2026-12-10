//! HarmonyOS folder picker bridge.
//!
//! Tauri's `dialog` plugin isn't compiled for `target_env = "ohos"`, and the
//! ArkTS runtime only hands Rust an `exit`/`createWebview` helper, so the app's
//! own `EntryAbility` supplies the folder picker instead: it wraps
//! `@ohos.file.picker`'s `DocumentViewPicker` and hands that callback to Rust
//! through the `initOhosPicker` napi export.
//!
//! A JS callback can only be called from the ArkTS main thread, so it is stored
//! as a threadsafe function — and building one requires an `Env`, which is why
//! the callback is registered from ArkTS (a napi export) rather than picked up
//! natively.

use std::cell::Cell;
use std::rc::Rc;
use std::sync::{Arc, LazyLock, RwLock};

use futures_channel::oneshot;
use napi_ohos::{
    bindgen_prelude::{CallbackContext, Function, PromiseRaw, Unknown},
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
    Error, Result, Status,
};

/// Absolute path of the picked folder, or `None` when the user dismissed the
/// picker (ArkTS resolves `undefined`).
type PickDirectoryOutput = Option<String>;

type PickDirectoryTsfn = ThreadsafeFunction<(), Unknown<'static>, (), Status, false>;

static PICK_DIRECTORY_TSFN: LazyLock<RwLock<Option<Arc<PickDirectoryTsfn>>>> =
    LazyLock::new(|| RwLock::new(None));

/// Store the ArkTS `pickDirectory` callback (a `() => Promise<string | undefined>`).
///
/// Must be called with a napi `Env`, i.e. from ArkTS on the main thread.
pub fn init(callback: Function<'_, (), Unknown<'static>>) -> Result<()> {
    let tsfn = callback
        .build_threadsafe_function()
        .callee_handled::<false>()
        .build()?;

    let mut guard = (*PICK_DIRECTORY_TSFN)
        .write()
        .map_err(|_| Error::from_reason("Failed to write PICK_DIRECTORY_TSFN"))?;
    guard.replace(Arc::new(tsfn));

    Ok(())
}

/// Present the system folder picker and wait for its result.
pub async fn pick_directory() -> Result<Option<String>> {
    let tsfn = get_pick_directory_tsfn().ok_or_else(|| {
        Error::from_reason("pickDirectory callback is not registered by ArkTS yet")
    })?;

    let (tx, rx) = oneshot::channel::<Result<PickDirectoryOutput>>();
    let status = tsfn.call_with_return_value(
        (),
        ThreadsafeFunctionCallMode::NonBlocking,
        move |result, _| {
            match result {
                Ok(value) => {
                    let tx_cell = Rc::new(Cell::new(Some(tx)));
                    let tx_in_catch = tx_cell.clone();
                    let promise = unknown_to_pick_directory_promise(value)?;
                    promise
                        .then(move |ctx| {
                            if let Some(sender) = tx_cell.replace(None) {
                                let _ = sender.send(Ok(ctx.value));
                            }
                            Ok(())
                        })?
                        .catch(move |ctx: CallbackContext<Unknown>| {
                            if let Some(sender) = tx_in_catch.replace(None) {
                                let _ = sender.send(Err(ctx.value.into()));
                            }
                            Ok(())
                        })?;
                }
                Err(err) => {
                    let _ = tx.send(Err(err));
                }
            }

            Ok(())
        },
    );

    if status != Status::Ok {
        return Err(Error::from_reason(format!(
            "call pickDirectory failed with status: {status:?}"
        )));
    }

    rx.await
        .map_err(|_| Error::from_reason("pickDirectory callback receiver dropped"))?
}

fn get_pick_directory_tsfn() -> Option<Arc<PickDirectoryTsfn>> {
    (*PICK_DIRECTORY_TSFN)
        .read()
        .ok()
        .and_then(|guard| guard.as_ref().map(Arc::clone))
}

fn unknown_to_pick_directory_promise(
    value: Unknown<'static>,
) -> Result<PromiseRaw<'static, PickDirectoryOutput>> {
    // Safety: the ArkTS pickDirectory callback always returns a
    // Promise<string | undefined>.
    unsafe { value.cast::<PromiseRaw<'static, PickDirectoryOutput>>() }
}
