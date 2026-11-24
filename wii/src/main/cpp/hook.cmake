# Wii games (Dolphin, the wii module): Gradle configures Dolphin's own top-level CMakeLists (its CMake only works as the
# top project) with this file as CMAKE_PROJECT_INCLUDE. Right after Dolphin's project() call it applies our patch,
# turns POKEDAISY on (the patch's switches) and defers the include of pk_wii.cmake, our library, to the end of the top
# directory, when Dolphin's targets exist. native-capture/wii_dump/hook.cmake does the same on the Mac.
# CMAKE_PROJECT_INCLUDE runs after every project() call (the externals have their own), so only the top one counts.
if(CMAKE_CURRENT_SOURCE_DIR STREQUAL CMAKE_SOURCE_DIR)
  include_guard(GLOBAL)
  set(DOLPHIN_DIR "${CMAKE_SOURCE_DIR}")
  include("${CMAKE_CURRENT_LIST_DIR}/../../../../third_party/patches/apply_dolphin_patch.cmake")
  set(POKEDAISY ON)
  add_compile_definitions(POKEDAISY)
  # A deferred call reads its variables when it runs, so the path is written in now (and a deferred call may not add a
  # directory: the target file is included into Dolphin's top one).
  cmake_language(EVAL CODE
    "cmake_language(DEFER DIRECTORY [[${CMAKE_SOURCE_DIR}]] CALL include [[${CMAKE_CURRENT_LIST_DIR}/pk_wii.cmake]])")
endif()
