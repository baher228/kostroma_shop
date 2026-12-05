package com.gringobochka.analitika.restart

import com.jakewharton.processphoenix.ProcessPhoenix
import com.gringobochka.analitika.audioqc.AudioQcVadService
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TabletRestartModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("TabletRestart")

    AsyncFunction("restart") {
      val activity = appContext.currentActivity
      check(activity != null && !activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus()) {
        "Приложение должно быть открыто, чтобы перезапуститься."
      }
      AudioQcVadService.restartIfIdle { ProcessPhoenix.triggerRebirth(activity) }
    }.runOnQueue(Queues.MAIN)
  }
}
