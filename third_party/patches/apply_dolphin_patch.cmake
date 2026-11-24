# Our changes to Dolphin (third_party/dolphin, pinned to upstream 2609b) live in dolphin-pokedaisy.patch: under POKEDAISY
# its Android glue loads no Java classes of Dolphin's own app (IDCache's JNI_OnLoad) and InputCommon leaves out the
# Android controller backend (the app drives the emulated controllers through the input overrider).
# Applied to the submodule's working tree at configure time - once: a tree that already has it is left alone - so a
# fresh checkout builds as is. Moving the submodule means re-making the patch (git -C third_party/dolphin diff).
#   include(.../apply_dolphin_patch.cmake) after setting DOLPHIN_DIR
set(PK_DOLPHIN_PATCH "${CMAKE_CURRENT_LIST_DIR}/dolphin-pokedaisy.patch")
execute_process(COMMAND git apply --reverse --check "${PK_DOLPHIN_PATCH}"
    WORKING_DIRECTORY "${DOLPHIN_DIR}" RESULT_VARIABLE PK_DOLPHIN_PATCHED OUTPUT_QUIET ERROR_QUIET)
if(NOT PK_DOLPHIN_PATCHED EQUAL 0)
    execute_process(COMMAND git apply "${PK_DOLPHIN_PATCH}"
        WORKING_DIRECTORY "${DOLPHIN_DIR}" RESULT_VARIABLE PK_DOLPHIN_APPLY ERROR_VARIABLE PK_DOLPHIN_ERR)
    if(NOT PK_DOLPHIN_APPLY EQUAL 0)
        message(FATAL_ERROR "Dolphin patch didn't apply (${PK_DOLPHIN_PATCH}): ${PK_DOLPHIN_ERR}")
    endif()
    message(STATUS "Dolphin: applied dolphin-pokedaisy.patch")
endif()
