package com.gringobochka.analitika.audioqc

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioQcVadRestartGuardTest {
  @Test
  fun activeSegmentDefersRestartUntilFinalized() {
    val guard = AudioQcVadRestartGuard()
    assertTrue(guard.tryStartSegment())
    assertNull(guard.idleGeneration())
    guard.finishSegment()
    assertTrue(guard.restartIfIdle(checkNotNull(guard.idleGeneration())) {})
  }

  @Test
  fun aSegmentCreatedAfterTheQueueWasSavedDefersRestart() {
    val guard = AudioQcVadRestartGuard()
    val savedGeneration = checkNotNull(guard.idleGeneration())
    assertTrue(guard.tryStartSegment())
    guard.finishSegment()
    assertFalse(guard.restartIfIdle(savedGeneration) { error("A newer segment must be saved first") })
    assertTrue(guard.restartIfIdle(checkNotNull(guard.idleGeneration())) {})
  }

  @Test
  fun restartReservationPreventsNewSegmentsAndIsReleasedOnFailure() {
    val guard = AudioQcVadRestartGuard()
    assertThrows(IllegalStateException::class.java) {
      guard.restartIfIdle(checkNotNull(guard.idleGeneration())) {
        assertFalse(guard.tryStartSegment())
        error("Unable to restart")
      }
    }
    assertTrue(guard.tryStartSegment())
    guard.finishSegment()
    assertTrue(guard.restartIfIdle(checkNotNull(guard.idleGeneration())) {})
    assertFalse(guard.tryStartSegment())
  }
}
