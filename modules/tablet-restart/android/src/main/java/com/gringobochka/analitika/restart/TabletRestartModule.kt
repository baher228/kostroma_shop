package com.gringobochka.analitika.restart

import com.jakewharton.processphoenix.ProcessPhoenix
import com.gringobochka.analitika.audioqc.AudioQcVadService
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TabletRestartModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("TabletRestart")

    AsyncFunction("restart") Coroutine { ->
      val context = requireNotNull(appContext.reactContext)
      AudioQcVadService.restartIfIdle(context) {
        val activity = appContext.currentActivity
        check(activity != null && !activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus()) {
          "Приложение должно быть открыто, чтобы перезапуститься."
        }
        ProcessPhoenix.triggerRebirth(activity)
      }
    }
  }
}
