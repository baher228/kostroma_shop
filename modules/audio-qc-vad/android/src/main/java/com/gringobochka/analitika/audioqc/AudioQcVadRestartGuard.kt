package com.gringobochka.analitika.audioqc

internal class AudioQcVadRestartGuard {
  private var activeSegments = 0
  private var segmentGeneration = 0L
  private var restartRequested = false

  @Synchronized
  fun tryStartSegment(): Boolean {
    if (restartRequested) return false
    activeSegments++
    segmentGeneration++
    return true
  }

  @Synchronized
  fun finishSegment() {
    activeSegments--
  }

  @Synchronized
  fun idleGeneration(): Long? =
    if (restartRequested || activeSegments > 0) null else segmentGeneration

  @Synchronized
  fun restartIfIdle(savedGeneration: Long, restart: () -> Unit): Boolean {
    if (idleGeneration() != savedGeneration) return false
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
