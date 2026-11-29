# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Keep reflection metadata used by Google Sign-In / Play Services and Firebase
-keepattributes Signature
-keepattributes *Annotation*
-keepattributes EnclosingMethod
-keepattributes InnerClasses
-keepattributes Exceptions

# Google Sign-In / Play Services Auth (com.google.android.gms:play-services-auth)
-keep class com.google.android.gms.auth.** { *; }
-keep class com.google.android.gms.common.** { *; }
-keep class com.google.android.gms.signin.** { *; }
-keep interface com.google.android.gms.** { *; }
-dontwarn com.google.android.gms.**

# codetrix-studio capacitor-google-auth plugin
-keep class com.codetrixstudio.capacitor.GoogleAuth.** { *; }

# Firebase (Auth / Analytics / Messaging)
-keep class com.google.firebase.** { *; }
-dontwarn com.google.firebase.**

# Kotlin coroutines internal debug-metadata class (referenced by a plugin's
# coroutines usage, e.g. @capacitor/filesystem) — not present at runtime and
# not needed; R8 (missing_rules.txt) generated this exact suppression itself.
-dontwarn kotlin.coroutines.jvm.internal.SpillingKt

# Capacitor core — the bridge reads plugin metadata reflectively at runtime
# (@CapacitorPlugin / @Permission annotation members, PluginHandle, Plugin
# base methods). With proguard-android-optimize.txt R8 renamed/stripped these
# and the app crashed on launch: NullPointerException in
# Plugin.getPermissionStates() from CameraPlugin.requestPermissions().
-keep class com.getcapacitor.** { *; }
-keep @interface com.getcapacitor.annotation.** { *; }
-keepattributes RuntimeVisibleAnnotations,RuntimeVisibleParameterAnnotations,AnnotationDefault

# Capacitor plugins (official + community) are invoked by name via reflection.
-keep class com.capacitorjs.plugins.** { *; }
-keep class io.capawesome.capacitorjs.plugins.** { *; }
-keep class com.ethan.expensetracker.** { *; }
