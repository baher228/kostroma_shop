package com.gringobochka.analitika.audioqc

internal class AudioQcVadRestartGuard {
  private var activeSegments = 0
  private var restartRequested = false

  @Synchronized
  fun tryStartSegment(): Boolean {
    if (restartRequested) return false
    activeSegments++
    return true
  }

  @Synchronized
  fun finishSegment() {
    activeSegments--
  }

  @Synchronized
  fun restartIfIdle(restart: () -> Unit): Boolean {
    if (restartRequested || activeSegments > 0) return false
    restartRequested = true
    try {
      restart()
      return true
    } catch (error: Throwable) {
      restartRequested = false
      throw error
    }
  }
}
