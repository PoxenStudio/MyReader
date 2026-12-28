// Applied over the generated MainActivity.kt by
// app/scripts/prepare-android-project.ts (src-tauri/gen/android is gitignored
// and recreated by `tauri android init`).
package {{PACKAGE}}

import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import com.mybooks.native_bridge.NativeBridgePlugin

class MainActivity : TauriActivity() {
  // Registered on this Activity so results still reach the plugin after the
  // Activity is recreated; Tauri's PluginManager launchers stay tied to the
  // first Activity.
  private val nasLoginLauncher =
    registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      NativeBridgePlugin.onNasLoginResult(result)
    }

  private val directoryPickerLauncher =
    registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      NativeBridgePlugin.onDirectoryPickerResult(result)
    }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Tauri creates each plugin once per process, but Android can recreate the
    // activity in the same process (e.g. a system font size change). Rebind the
    // native bridge plugin to the new activity instead of leaving it on the
    // destroyed one.
    NativeBridgePlugin.replaceDestroyed(this, recreated = savedInstanceState != null)
    NativeBridgePlugin.attachActivityResultLaunchers(
      nasLoginLauncher,
      directoryPickerLauncher,
    )
  }
}
