//! The arbitrary-precision loops of Infinite Mandelbrot in native code.
//!
//! Each of them exists in TypeScript as well, for the browser. Both compute the same
//! results to the last bit, which tests/native/core.test.ts verifies.

pub mod bla;
pub mod escape;
pub mod float;
pub mod int;
pub mod library;
pub mod narrow;
pub mod nucleus;
pub mod orbit;
