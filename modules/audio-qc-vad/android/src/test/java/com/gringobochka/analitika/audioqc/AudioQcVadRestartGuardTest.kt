package com.gringobochka.analitika.audioqc

import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioQcVadRestartGuardTest {
  @Test
  fun activeSegmentDefersRestartUntilFinalized() {
    val guard = AudioQcVadRestartGuard()
    assertTrue(guard.tryStartSegment())
    assertFalse(guard.restartIfIdle { error("Restart interrupted recording") })
    guard.finishSegment()
    assertTrue(guard.restartIfIdle {})
  }

  @Test
  fun restartReservationPreventsNewSegmentsAndIsReleasedOnFailure() {
    val guard = AudioQcVadRestartGuard()
    assertThrows(IllegalStateException::class.java) {
      guard.restartIfIdle {
        assertFalse(guard.tryStartSegment())
        error("Unable to restart")
      }
    }
    assertTrue(guard.tryStartSegment())
    guard.finishSegment()
    assertTrue(guard.restartIfIdle {})
    assertFalse(guard.tryStartSegment())
  }
}
