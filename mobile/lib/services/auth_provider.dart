import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../models/models.dart';

class AuthProvider extends ChangeNotifier {
  final SupabaseClient _client = Supabase.instance.client;
  StreamSubscription<AuthState>? _authSubscription;
  UserProfile? _currentUser;
  bool _isLoading = true;

  UserProfile? get currentUser => _currentUser;
  bool get isAuthenticated =>
      _client.auth.currentSession != null && _currentUser != null;
  UserRole get role => _currentUser?.role ?? UserRole.viewer;
  bool get canReview => role.canReview;
  bool get canManageSystem => role.canManageSystem;
  bool get isReadOnly => role.isReadOnly;
  bool get isLoading => _isLoading;

  AuthProvider() {
    _restoreSession();
  }

  Future<void> _restoreSession() async {
    _authSubscription = _client.auth.onAuthStateChange.listen(
      (state) => _setUser(state.session?.user),
      onError: (Object error) =>
          debugPrint('Supabase Auth state stream failed: $error'),
    );

    _setUser(_client.auth.currentUser);

    // Remove data written by the retired local/demo authentication flow.
    const legacyStorage = FlutterSecureStorage();
    try {
      await Future.wait([
        legacyStorage.delete(key: 'session_token'),
        legacyStorage.delete(key: 'user_profile'),
        legacyStorage.delete(key: 'session_timeout_hours'),
      ]);
    } catch (error) {
      debugPrint('Could not clear retired local sign-in data: $error');
    }

    _isLoading = false;
    notifyListeners();
  }

  void _setUser(User? user) {
    if (user == null) {
      _currentUser = null;
    } else {
      final email = user.email ?? '';
      final displayName =
          user.userMetadata?['full_name']?.toString() ??
          user.userMetadata?['name']?.toString() ??
          (email.contains('@')
              ? email.substring(0, email.indexOf('@'))
              : email);
      // App metadata is managed by trusted Supabase administrators. Do not
      // grant roles based on email text or user-editable metadata.
      final appRole = user.appMetadata['role']?.toString();
      final avatarUrl = user.userMetadata?['avatar_url']?.toString() ??
          user.userMetadata?['picture']?.toString();
      _currentUser = UserProfile(
        id: user.id,
        email: email,
        role: UserRoleExt.fromString(appRole),
        name: displayName.isEmpty ? 'User' : displayName,
        avatarUrl: avatarUrl,
      );
      unawaited(_loadProfileAvatar(_currentUser!));
    }
    _isLoading = false;
    notifyListeners();
  }

  Future<void> _loadProfileAvatar(UserProfile user) async {
    try {
      final row = await _client.from('users').select('avatar_url')
          .eq('id', user.id).maybeSingle();
      final avatar = row?['avatar_url'] as String?;
      if (!identical(_currentUser, user) || avatar == null) return;
      _setAvatar(user, avatar.isEmpty ? null : avatar);
    } catch (error) {
      debugPrint('Could not load the profile picture: $error');
    }
  }

  Future<void> updateAvatar(String? newAvatarUrl) async {
    final user = _currentUser;
    if (user == null) throw StateError('Sign in to update your profile picture.');

    // Profile images can be data URLs. Keeping them in Auth metadata makes
    // every access token carry the image and exceed request header limits.
    final row = await _client.from('users')
        .update({'avatar_url': newAvatarUrl ?? ''})
        .eq('id', user.id).select('id').maybeSingle();
    if (row == null) throw StateError('Your profile picture could not be saved.');
    if (_currentUser?.id == user.id) _setAvatar(_currentUser!, newAvatarUrl);
  }

  void _setAvatar(UserProfile user, String? avatarUrl) {
    _currentUser = UserProfile(
      id: user.id,
      email: user.email,
      role: user.role,
      name: user.name,
      avatarUrl: avatarUrl,
    );
    notifyListeners();
  }

  Future<bool> login({required String email, required String password}) async {
    final response = await _client.auth.signInWithPassword(
      email: email.trim(),
      password: password,
    );
    _setUser(response.user);
    return response.user != null;
  }

  Future<void> logout() async {
    await _client.auth.signOut();
    _setUser(null);
  }

  @override
  void dispose() {
    _authSubscription?.cancel();
    super.dispose();
  }
}
