// Wii games: Dolphin (third_party/dolphin) and our front end to it (src/main/cpp), packed as libpk_wii.so into the app,
// with Dolphin's Sys data (game settings, shaders) as assets under dolphin/Sys. No Kotlin here: the JNI functions
// belong to the app's com.pokedaisy.app.wii.WiiNative, which loads this library only when BuildConfig.FEATURE_WII says
// it was built in. Included by settings.gradle.kts only with the wii flag (docs/plans/battle-revolution.md).
plugins {
    id("com.android.library")
}

val dolphin = rootProject.file("third_party/dolphin")

// Dolphin's Sys folder, less what an app without Dolphin's UI or other languages' title lists never reads.
val dolphinSys = tasks.register<Sync>("dolphinSys") {
    from(dolphin.resolve("Data/Sys")) {
        exclude("Themes/**", "wiitdb-*.txt", "totaldb.dsy")
    }
    into(layout.buildDirectory.dir("generated/dolphinSys/dolphin/Sys"))
}

android {
    namespace = "com.pokedaisy.wii"
    compileSdk = 34
    ndkVersion = "28.2.13676358"

    defaultConfig {
        // Dolphin's JIT and our devices: arm64 only. Android 10+, like the 3DS games (the app checks before loading).
        minSdk = 29
        ndk { abiFilters += "arm64-v8a" }
        externalNativeBuild {
            cmake {
                arguments += listOf(
                    "-DANDROID_STL=c++_static",
                    "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON",
                    // Our hook: the patch, POKEDAISY, and pk_wii added after Dolphin's targets.
                    "-DCMAKE_PROJECT_INCLUDE=${file("src/main/cpp/hook.cmake").absolutePath}",
                    // What a front end inside our app needs, nothing else.
                    "-DENABLE_TESTS=OFF", "-DUSE_MGBA=OFF", "-DENABLE_AUTOUPDATE=OFF", "-DENABLE_ANALYTICS=OFF",
                    "-DUSE_DISCORD_PRESENCE=OFF", "-DUSE_UPNP=OFF", "-DUSE_RETRO_ACHIEVEMENTS=OFF",
                    "-DENABLE_LLVM=OFF", "-DENCODE_FRAMEDUMPS=OFF", "-DENABLE_CUBEB=OFF",
                )
                // Only ours: Dolphin's own Android library (`main`) and its hooks aren't wanted.
                targets += "pk_wii"
            }
        }
    }

    buildTypes {
        // Unoptimised, a Wii game can't run at all: debug builds compile the core as a release would.
        debug { externalNativeBuild { cmake { arguments += "-DCMAKE_BUILD_TYPE=Release" } } }
    }

    externalNativeBuild {
        cmake {
            // Dolphin's own top-level CMakeLists: its CMake only works as the top project (hook.cmake adds ours).
            path = dolphin.resolve("CMakeLists.txt")
            version = "3.31.6"
        }
    }

    sourceSets["main"].assets.srcDir(dolphinSys.map { layout.buildDirectory.dir("generated/dolphinSys").get() })
}

tasks.named("preBuild") { dependsOn(dolphinSys) }
