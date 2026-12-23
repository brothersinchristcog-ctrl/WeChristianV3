import React, { useState, useEffect } from 'react';
import { StyleSheet, View, Text, ScrollView, TouchableOpacity, StatusBar, Platform, ActivityIndicator, Modal, PanResponder, Animated, Dimensions, Linking, Alert, Image, BackHandler, Clipboard, ToastAndroid } from 'react-native';
import { ChevronLeft, ArrowLeft, Bell, Calendar, Info, MessageCircle, AlertTriangle, X, Gift, Heart, Sparkles, Trash2, Tv, BookOpen, Music, Mic, Video, Droplets, Layers, UserCheck, Zap, HeartHandshake } from 'lucide-react-native';
import { openZoomMeeting } from '../utils/ZoomLauncher';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LinearGradient } from 'expo-linear-gradient';
import firestore, { 
  getFirestore, 
  collection, 
  query, 
  where,
  orderBy, 
  limit, 
  onSnapshot 
} from '@react-native-firebase/firestore';
import { useAuth } from '../context/AuthContext';
import { formatDateDisplay } from '../utils/DateUtils';
import { useChurch } from '../context/ChurchContext';
import { useLanguage } from '../context/LanguageContext';
import NotificationService from '../services/NotificationService';

// Helper to convert any ISO dates (YYYY-MM-DD) inside text to DD-MM-YYYY format
function formatDatesInText(text: string): string {
  if (!text) return '';
  return text.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3-$2-$1');
}

const SCREEN_WIDTH = Dimensions.get('window').width;
const SWIPE_THRESHOLD = SCREEN_WIDTH * 0.35;
const ROSTER_NOTIFICATION_TYPES = [
  'admin_roster_alert',
  'service_roster',
  'service_assignment',
  'service_responsibility_broadcast',
  'service_reminder',
  'rehearsal_alert',
];

function SwipeableRow({ children, onDelete }: { children: React.ReactNode; onDelete: () => void }) {
  const { t } = useLanguage();
  const translateX = React.useRef(new Animated.Value(0)).current;

  const panResponder = React.useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onStartShouldSetPanResponderCapture: () => false,
      onMoveShouldSetPanResponder: (_, gestureState) => {
        // Claim the gesture if it's primarily horizontal and moving left-to-right
        const isHorizontal = Math.abs(gestureState.dx) > 10 && Math.abs(gestureState.dy) < 10;
        return isHorizontal && gestureState.dx > 0;
      },
      onMoveShouldSetPanResponderCapture: (_, gestureState) => {
        const isHorizontal = Math.abs(gestureState.dx) > 10 && Math.abs(gestureState.dy) < 10;
        return isHorizontal && gestureState.dx > 0;
      },
      onPanResponderGrant: () => {
        // Swipe starts - lock scroll or capture gesture
      },
      onPanResponderMove: (_, gestureState) => {
        if (gestureState.dx > 0) {
          translateX.setValue(gestureState.dx);
        } else {
          translateX.setValue(0);
        }
      },
      onPanResponderRelease: (_, gestureState) => {
        if (gestureState.dx > SWIPE_THRESHOLD) {
          Animated.timing(translateX, {
            toValue: SCREEN_WIDTH,
            duration: 200,
            useNativeDriver: true,
          }).start(() => {
            onDelete();
          });
        } else {
          Animated.spring(translateX, {
            toValue: 0,
            tension: 40,
            friction: 7,
            useNativeDriver: true,
          }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(translateX, {
          toValue: 0,
          tension: 40,
          friction: 7,
          useNativeDriver: true,
        }).start();
      },
      onPanResponderTerminationRequest: () => false,
    })
  ).current;

  const opacity = translateX.interpolate({
    inputRange: [0, SWIPE_THRESHOLD],
    outputRange: [0.3, 1],
    extrapolate: 'clamp',
  });

  return (
    <View style={styles.swipeContainer}>
      <Animated.View style={[styles.swipeBackdrop, { opacity }]}>
        <View style={styles.swipeBackdropContent}>
          <Trash2 size={20} color="#fff" />
          <Text style={styles.swipeBackdropTxt}>{t('updates.deleted')}</Text>
        </View>
      </Animated.View>

      <Animated.View
        style={{ transform: [{ translateX }] }}
        {...panResponder.panHandlers}
      >
        {children}
      </Animated.View>
    </View>
  );
}

// Strip HTML tags from rich-text fields (e.g., promise content stored as HTML)
function stripHtml(html: string): string {
  if (!html) return '';
  return html
    .replace(/<[^>]+>/g, '')        // remove tags
    .replace(/&nbsp;/g, ' ')        // decode &nbsp;
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')     // collapse excessive newlines
    .trim();
}

export default function UpdatesScreen({ navigation, route }: any) {
  const { highlightId, highlightType } = route?.params || {};
  const { t } = useLanguage();
  const { user, member, viewMode, setViewMode, isPlatformSuperAdmin } = useAuth();
  const memberUserType = String(member?.userType || '').toUpperCase();
  const isAdmin = memberUserType.includes('ADMIN') ||
                  memberUserType.includes('SUPER') ||
                  memberUserType.includes('PASTOR') ||
                  Boolean((member as any)?.isAdmin) ||
                  Boolean(isPlatformSuperAdmin);
  const showAdminView = isAdmin && viewMode === 'admin';
  const { activeChurch } = useChurch();
  const cacheScopeKey = `${activeChurch?.id || member?.churchId || 'default'}:${showAdminView ? 'admin' : 'member'}`;

  const getTypeName = (type: string) => {
    if (type === 'testimony_admin' || type === 'testimony_member_status' || type === 'testimony_published' || type === 'testimony') return 'TESTIMONY';
    if (type && type.startsWith('volunteer')) return 'VOLUNTEER';
    if (type === 'baptism_request_admin' || type === 'baptism_request') return 'BAPTISM REQUEST';
    if (type === 'baptism' || type === 'baptism_request_member') return 'BAPTISM';
    if (type === 'admin_roster_alert') return 'SERVICE ROSTER ALERT';
    if (type === 'service_roster') return 'SERVICE ROSTER';
    if (type === 'service_assignment') return 'SERVICE ASSIGNMENT';
    if (type === 'service_responsibility_broadcast') return 'OPEN DUTY AVAILABLE';
    if (type === 'service_reminder') return 'SERVICE REMINDER';
    if (type === 'rehearsal_alert') return 'REHEARSAL SCHEDULED';
    if (type === 'care_cell_visit_declined') return 'VISIT DECLINED';
    if (type === 'care_cell_visit') return 'CARE CELL VISIT';
    if (type === 'care_cell_meeting') return 'CARE CELL MEETING';
    if (type === 'care_cell_announcement') return 'CARE CELL NOTICE';
    if (type === 'care_cell_prayer') return 'CARE CELL PRAYER';
    if (type === 'prayer_request_public') return 'CHURCH PRAYER WALL';
    if (type === 'prayer_request_admin') return 'PRAYER REQUEST';
    if (type === 'prayer_request_member') return 'PRAYER UPDATE';
    if (type === 'job_opportunity_new') return 'JOB CIRCLE';
    if (type === 'job_application_admin') return 'JOB APPLICATION';
    if (type === 'job_application_member') return 'APPLICATION UPDATE';
    if (type === 'kids_check_in' || type === 'kids_check_out' || type === 'kids_absent') return 'KIDS MINISTRY';
    if (type === 'kids_safety_admin') return 'KIDS SAFETY';
    if (type === 'matrimony_profile_admin' || type === 'matrimony_report_admin') return 'WE CHRISTIAN MATRIMONY';
    if (!type) return (t('updates.types.announcement') || 'ANNOUNCEMENT').toUpperCase();
    const trans = t(`updates.types.${type}`);
    return trans && trans !== `updates.types.${type}` ? trans.toUpperCase() : type.toUpperCase();
  };

  const cachedUpdatesInit = (() => {
    const cacheMap = (globalThis as any).__updatesScreenCacheMap;
    const scoped = cacheMap && cacheMap[cacheScopeKey];
    return Array.isArray(scoped) ? scoped : [];
  })();
  const [dynamicUpdates, setDynamicUpdates] = useState<any[]>(cachedUpdatesInit);
  const [broadcastsList, setBroadcastsList] = useState<any[]>([]);
  const [churchNotifsList, setChurchNotifsList] = useState<any[]>([]);
  const [meetingsList, setMeetingsList] = useState<any[]>([]);
  const [memberNotifsList, setMemberNotifsList] = useState<any[]>([]);

  useEffect(() => {
    // 1. Gather all meeting IDs from broadcastsList to prevent synthetic duplicate from meetingsList
    const broadcastMeetingIds = new Set(
      broadcastsList
        .filter(b => b.meetingId || (b.type === 'online_meeting' && b.id))
        .map(b => b.meetingId || b.id)
    );

    // Filter out synthetic meetings if a broadcast already covers this meeting
    const filteredMeetings = meetingsList.filter(m => !broadcastMeetingIds.has(m.id));

    // 2. Deduplicate repeated "Live Now" broadcasts for the exact same meeting (keeps only the latest one)
    const seenLiveMeetingIds = new Set<string>();
    const deduplicatedBroadcasts = broadcastsList.filter(item => {
      const isLiveNow = item.type === 'online_meeting' && (item.title?.includes('Live Now') || item.title?.includes('Live'));
      const mId = item.meetingId || item.id;
      if (isLiveNow && mId) {
        if (seenLiveMeetingIds.has(mId)) {
          return false; // Skip older duplicate "Live Now" entry
        }
        seenLiveMeetingIds.add(mId);
      }
      return true;
    });

    const combined = [...deduplicatedBroadcasts, ...churchNotifsList, ...filteredMeetings, ...memberNotifsList].sort((a, b) => (b.rawDate || 0) - (a.rawDate || 0));
    const seenIds = new Set<string>();
    const seenRosterAlertKeys = new Set<string>();
    const seenOpenDutyKeys = new Set<string>();
    const deduplicated = combined.filter(item => {
      if (!item || !item.id) return false;
      if (seenIds.has(item.id)) return false;
      seenIds.add(item.id);

      // Deduplicate admin roster alerts for same service and content
      if (item.type === 'admin_roster_alert') {
        const rosterKey = `${item.serviceId || ''}|${item.title || ''}|${item.content || ''}`;
        if (seenRosterAlertKeys.has(rosterKey)) return false;
        seenRosterAlertKeys.add(rosterKey);
      }

      // Deduplicate open responsibility broadcast notices (e.g. from broadcast + member notif channels)
      if (item.type === 'service_responsibility_broadcast') {
        const dutyKey = `${item.serviceId || ''}|${item.roleId || ''}|${item.title || ''}`;
        if (seenOpenDutyKeys.has(dutyKey)) return false;
        seenOpenDutyKeys.add(dutyKey);
      }

      return true;
    });
    if (deduplicated.length > 0) {
      if (!(globalThis as any).__updatesScreenCacheMap) {
        (globalThis as any).__updatesScreenCacheMap = {};
      }
      (globalThis as any).__updatesScreenCacheMap[cacheScopeKey] = deduplicated;
    }
    setDynamicUpdates(deduplicated);
  }, [broadcastsList, churchNotifsList, meetingsList, memberNotifsList, cacheScopeKey]);
  const [selectedUpdate, setSelectedUpdate] = useState<any | null>(null);
  const [loading, setLoading] = useState(cachedUpdatesInit.length === 0);
  const [hasAutoOpened, setHasAutoOpened] = useState(false);
  const [deletedIds, setDeletedIds] = useState<string[]>([]);

  const navigateToAdminTab = (targetTab: string, extraParams: Record<string, any> = {}) => {
    const payload: Record<string, any> = {
      targetTab,
      churchId: extraParams.churchId || activeChurch?.id || member?.churchId || undefined,
      ...extraParams,
      timestamp: Date.now(),
    };
    if (showAdminView) {
      navigation.navigate('AdminRoot', payload);
      return;
    }
    if (isAdmin) {
      NotificationService.dispatchNotification(
        {
          data: {
            ...payload,
            screen: 'AdminRoot',
          },
        },
        navigation
      );
    }
  };

  const handleBack = () => {
    if (selectedUpdate) {
      setSelectedUpdate(null);
      return;
    }
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      try {
        const state = navigation.getState();
        const routeNames = state?.routeNames || [];
        if (showAdminView && routeNames.includes('AdminRoot')) {
          navigation.navigate('AdminRoot');
        } else if (routeNames.includes('Tabs')) {
          navigation.navigate('Tabs', { screen: 'Home' });
        } else if (routeNames.includes('AdminRoot')) {
          navigation.navigate('AdminRoot');
        } else if (showAdminView) {
          navigation.navigate('AdminRoot');
        } else {
          navigation.navigate('Tabs', { screen: 'Home' });
        }
      } catch (err) {
        console.warn('handleBack error:', err);
      }
    }
  };

  useEffect(() => {
    const backAction = () => {
      if (selectedUpdate) {
        setSelectedUpdate(null);
        return true;
      }
      if (navigation.canGoBack()) {
        navigation.goBack();
        return true;
      } else {
        try {
          const state = navigation.getState();
          const routeNames = state?.routeNames || [];
          if (showAdminView && routeNames.includes('AdminRoot')) {
            navigation.navigate('AdminRoot');
          } else if (routeNames.includes('Tabs')) {
            navigation.navigate('Tabs', { screen: 'Home' });
          } else if (routeNames.includes('AdminRoot')) {
            navigation.navigate('AdminRoot');
          } else if (showAdminView) {
            navigation.navigate('AdminRoot');
          } else {
            navigation.navigate('Tabs', { screen: 'Home' });
          }
        } catch (err) {
          console.warn('backAction error:', err);
        }
        return true;
      }
    };

    const backHandler = BackHandler.addEventListener('hardwareBackPress', backAction);
    return () => backHandler.remove();
  }, [selectedUpdate, navigation, showAdminView]);

  useEffect(() => {
    const loadDeletedIds = async () => {
      try {
        const stored = await AsyncStorage.getItem('@deleted_notification_ids');
        if (stored) {
          setDeletedIds(JSON.parse(stored));
        }
      } catch (e) {
        console.warn('Error loading deleted notification IDs:', e);
      }
    };
    loadDeletedIds();
  }, []);

  const handleDeleteUpdate = async (id: string) => {
    try {
      const updated = [...deletedIds, id];
      setDeletedIds(updated);
      await AsyncStorage.setItem('@deleted_notification_ids', JSON.stringify(updated));
    } catch (e) {
      console.error('Error persisting deleted notification ID:', e);
    }
  };

  useEffect(() => {
    const churchToQuery = activeChurch?.id || member?.churchId;
    const scopedCache = (globalThis as any).__updatesScreenCacheMap?.[cacheScopeKey];
    if (Array.isArray(scopedCache) && scopedCache.length > 0) {
      setDynamicUpdates(scopedCache);
      setLoading(false);
    } else {
      setDynamicUpdates([]);
      setLoading(true);
    }
    setBroadcastsList([]);
    setChurchNotifsList([]);
    setMeetingsList([]);
    setMemberNotifsList([]);

    if (!churchToQuery) {
      setLoading(false);
      return;
    }

    const parseUpdateDoc = (docId: string, data: any, hasPendingWrite: boolean = false) => {
      if (!data) return null;

      // SECURITY: If broadcast is targeted to a specific church, skip it if not for this user's church
      if (data.targetChurchId && churchToQuery && data.targetChurchId !== churchToQuery) {
        return null;
      }

      // Phone matcher helper
      const uPhone = user?.phoneNumber || '';
      const mPhone = member?.phone || (member as any)?.mobile || (member as any)?.phoneNumber || '';
      const checkPhoneMatch = (targetPhoneStr?: string) => {
        if (!targetPhoneStr || typeof targetPhoneStr !== 'string') return false;
        const target = targetPhoneStr.replace(/\D/g, '');
        if (target.length < 6) return false;
        const m1 = uPhone && uPhone.replace(/\D/g, '').endsWith(target);
        const m2 = mPhone && mPhone.replace(/\D/g, '').endsWith(target);
        const m3 = target.endsWith(uPhone.replace(/\D/g, '')) && uPhone.length >= 6;
        const m4 = target.endsWith(mPhone.replace(/\D/g, '')) && mPhone.length >= 6;
        return Boolean(m1 || m2 || m3 || m4);
      };

      // SECURITY 2: Admin-only broadcasts (e.g. New Baptism Request, Admin Service Roster Alerts, Visit Declines)
      const isForAdmin = data.type === 'baptism_request_admin' || 
                         data.type === 'prayer_request_admin' || 
                         data.type === 'admin_roster_alert' ||
                         data.type === 'testimony_admin' ||
                         data.type === 'volunteer_application_admin' ||
                         data.type === 'care_cell_visit_declined' ||
                         data.type === 'job_application_admin' ||
                         data.type === 'kids_safety_admin' ||
                         data.type === 'matrimony_profile_admin' ||
                         data.type === 'matrimony_report_admin' ||
                         data.targetRole === 'admin' ||
                         data.title?.includes('New Baptism Request') ||
                         data.title?.includes('New Prayer Request') ||
                         data.title?.includes('New Testimony Submitted') ||
                         data.title?.includes('New Volunteer Application');
      if (isForAdmin && (!isAdmin || !showAdminView)) {
        return null; // Non-admin members AND admins in member view must NEVER see admin notifications
      }

      // SECURITY 3: Member-specific status updates (e.g. Baptism Request Approved / Rejected / Under Review)
      const isMemberBaptismUpdate = 
        data.type === 'baptism_request_member' || 
        data.type === 'baptism_request' || 
        (data.title && (
          data.title.includes('Baptism Request') ||
          data.title.includes('Baptism Approved') ||
          data.title.includes('Baptism Rejected')
        ));

      if (isMemberBaptismUpdate) {
        if (showAdminView) {
          return null;
        }
        const currentMemberId = member?.id || user?.uid || '';
        const idMatches = Boolean(data.targetMemberId && currentMemberId && data.targetMemberId === currentMemberId);
        const phoneMatches = Boolean(checkPhoneMatch(data.targetPhone));
        if (!idMatches && !phoneMatches) {
          return null;
        }
      }

      // SECURITY 3B: Member-specific volunteer application decisions (Approved / Not Approved)
      const isMemberVolunteerDecision =
        data.type === 'volunteer_application_member' ||
        (data.type === 'volunteer' && (data.status === 'approved' || data.status === 'rejected'));

      if (isMemberVolunteerDecision) {
        if (showAdminView) {
          return null; // Admins in admin mode manage applications via the Admin Dashboard Volunteer tab
        }
        const currentMemberId = member?.id || user?.uid || '';
        const targetMid = data.targetMemberId || data.recipientId || data.memberId || '';
        const idMatches = Boolean(
          (currentMemberId && targetMid && targetMid === currentMemberId) ||
          (user?.uid && targetMid && targetMid === user.uid) ||
          (member?.id && targetMid && targetMid === member.id)
        );
        const phoneMatches = Boolean(checkPhoneMatch(data.targetPhone || data.memberPhone));
        if (!idMatches && !phoneMatches) {
          return null; // Delivered ONLY to the target applicant
        }
      }

      // SECURITY 4: Any targeted notification by member ID
      const targetMid = data.targetMemberId || data.recipientId;
      if (targetMid) {
        const currentMemberId = member?.id || user?.uid || '';
        const idMatches = Boolean(
          (currentMemberId && targetMid === currentMemberId) ||
          (user?.uid && targetMid === user.uid) ||
          (member?.id && targetMid === member.id)
        );
        const phoneMatches = Boolean(checkPhoneMatch(data.targetPhone));
        if (!idMatches && !phoneMatches) {
          return null;
        }
      }

      // SECURITY 5: Targeted notification by phone
      if (data.targetPhone && typeof data.targetPhone === 'string' && data.targetPhone.trim().length > 0) {
        if (!checkPhoneMatch(data.targetPhone)) {
          return null;
        }
      }

      // SECURITY 6: Array-targeted member notifications (e.g. targeted Care Cell visits)
      if (Array.isArray(data.targetMemberIds) && data.targetMemberIds.length > 0) {
        const currentMemberId = member?.id || user?.uid || '';
        const idInTargets = Boolean(
          (currentMemberId && data.targetMemberIds.includes(currentMemberId)) ||
          (user?.uid && data.targetMemberIds.includes(user.uid)) ||
          (member?.id && data.targetMemberIds.includes(member.id))
        );
        const phoneInTargets = Array.isArray(data.targetPhones)
          ? data.targetPhones.some((p: any) => typeof p === 'string' && checkPhoneMatch(p))
          : false;
        if (!idInTargets && !phoneInTargets) {
          return null;
        }
      } else if (Array.isArray(data.targetPhones) && data.targetPhones.length > 0) {
        const phoneInTargets = data.targetPhones.some((p: any) => typeof p === 'string' && checkPhoneMatch(p));
        if (!phoneInTargets) {
          return null;
        }
      }

      // Determine icon, color and type classification
      let icon = Bell;
      let color = '#3b82f6';
      let resolvedType = data.type || 'announcement';

      if (data.type === 'online_meeting') {
        icon = Video;
        color = '#3b82f6';
        resolvedType = 'online_meeting';
      } else if (data.type === 'youtube_live' || data.type === 'live' || (data.title?.includes('🎥') && !data.title?.toLowerCase().includes('online meeting') && !data.title?.toLowerCase().includes('google meet') && !data.title?.toLowerCase().includes('zoom'))) {
        icon = Tv;
        color = '#ef4444';
        resolvedType = 'youtube_live';
      } else if (data.type === 'emergency' || data.title?.includes('🚨')) {
        icon = AlertTriangle;
        color = '#ef4444';
        resolvedType = 'emergency';
      } else if (
        data.type === 'quiz' ||
        data.type === 'quiz_scheduled' ||
        data.type === 'bible_quiz' ||
        data.screen === 'BibleQuizDetail' ||
        data.quizId ||
        data.title?.toLowerCase().includes('quiz') ||
        data.title?.includes('క్విజ్')
      ) {
        icon = BookOpen;
        color = '#1a2d5a';
        resolvedType = 'quiz';
      } else if (data.type === 'event' || data.title?.includes('📅')) {
        icon = Calendar;
        color = '#10b981';
        resolvedType = 'event';
      } else if (data.type === 'admin_roster_alert' || data.title?.includes('Response Deadline Expired') || data.title?.includes('No Volunteers:') || data.title?.includes('All Volunteers Declined') || data.title?.includes('Unfilled Dut')) {
        icon = Layers;
        color = '#c0392b';
        resolvedType = 'admin_roster_alert';
      } else if (data.type === 'service_roster' || data.title?.includes('Service Roster') || data.title?.includes('Roster Published')) {
        icon = Layers;
        color = '#059669';
        resolvedType = 'service_roster';
      } else if (data.type === 'service_assignment' || data.title?.includes('Service Assignment') || data.title?.includes('Ministry Responsibility')) {
        icon = UserCheck;
        color = '#1a2d5a';
        resolvedType = 'service_assignment';
      } else if (data.type === 'service_responsibility_broadcast' || data.title?.includes('Responsibility Available')) {
        icon = Zap;
        color = '#d97706';
        resolvedType = 'service_responsibility_broadcast';
      } else if (data.type === 'service_reminder' || data.title?.includes('Serving Tomorrow')) {
        icon = Bell;
        color = '#059669';
        resolvedType = 'service_reminder';
      } else if (data.type === 'rehearsal_alert' || data.title?.includes('Rehearsal Scheduled')) {
        icon = Music;
        color = '#7C3AED';
        resolvedType = 'rehearsal_alert';
      } else if (data.type === 'baptism_request_admin' || data.title?.includes('New Baptism Request')) {
        icon = Droplets;
        color = '#0284c7';
        resolvedType = 'baptism_request_admin';
      } else if (
        data.type === 'baptism_request_member' || 
        data.type === 'baptism_request' || 
        data.title?.includes('Baptism Request Update') || 
        data.title?.includes('Baptism Request Approved')
      ) {
        icon = Droplets;
        color = '#0284c7';
        resolvedType = 'baptism';
      } else if (data.title?.includes('🎂') || data.content?.includes('Birthday') || data.type === 'birthday') {
        icon = Gift;
        color = '#d97706';
        resolvedType = 'birthday';
      } else if (data.title?.includes('🎉') || data.title?.includes('🕊️') || data.content?.includes('Baptism') || data.title?.includes('Baptism') || data.type === 'celebration') {
        icon = Droplets;
        color = '#0284c7';
        resolvedType = 'celebration';
      } else if (data.title?.includes('💐') || data.content?.includes('Anniversary') || data.title?.includes('Anniversary') || data.type === 'anniversary') {
        icon = Heart;
        color = '#be185d';
        resolvedType = 'anniversary';
      } else if (data.type === 'promise' || data.title?.includes('Promise') || data.title?.includes('వాగ్దానం')) {
        icon = BookOpen;
        color = '#8b5cf6';
        resolvedType = 'promise';
      } else if (data.type === 'song' || data.title?.includes('Song') || data.title?.includes('🎵')) {
        icon = Music;
        color = '#ec4899';
        resolvedType = 'song';
      } else if (data.type === 'sermon' || data.title?.includes('Sermon') || data.title?.includes('Message')) {
        icon = Mic;
        color = '#6366f1';
        resolvedType = 'sermon';
      } else if (
        data.type === 'testimony_admin' || 
        data.type === 'testimony_member_status' || 
        data.type === 'testimony_published' || 
        data.type === 'testimony' || 
        data.title?.toLowerCase().includes('testimony') || 
        data.title?.includes('సాక్ష్యం')
      ) {
        icon = Sparkles;
        color = '#d97706';
        resolvedType = data.type || 'testimony';
      } else if (data.type === 'care_cell_visit_declined') {
        icon = AlertTriangle;
        color = '#e11d48';
        resolvedType = 'care_cell_visit_declined';
      } else if (
        data.type === 'prayer_request_public' ||
        data.type === 'prayer_request_member' ||
        data.type === 'prayer_request_admin'
      ) {
        icon = HeartHandshake;
        color = '#7c3aed';
        resolvedType = data.type;
      } else if (
        data.type === 'care_cell_visit' ||
        data.type === 'care_cell_meeting' ||
        data.type === 'care_cell_announcement' ||
        data.type === 'care_cell_prayer'
      ) {
        icon = HeartHandshake;
        color = '#059669';
        resolvedType = data.type;
      } else if (
        data.type?.startsWith('volunteer') || 
        data.title?.toLowerCase().includes('volunteer')
      ) {
        icon = HeartHandshake;
        color = '#059669';
        resolvedType = data.type || 'volunteer';
      }
      let dateStr = data.date || data.serviceDate || new Date().toISOString().split('T')[0];

      // Try to extract exact time if available
      if (data.createdAt && typeof data.createdAt.toDate === 'function') {
        const dt = data.createdAt.toDate();
        const timeStr = dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
        dateStr = `${dateStr} • ${timeStr}`;
      } else if (typeof data.createdAt === 'number' || typeof data.createdAt === 'string') {
        const dt = new Date(data.createdAt);
        if (!isNaN(dt.getTime())) {
          const timeStr = dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
          dateStr = `${dateStr} • ${timeStr}`;
        }
      }

      return {
        id: docId,
        title: data.title || t('updates.announcement'),
        content: formatDatesInText(stripHtml(data.content || data.body || '')),
        date: dateStr,
        type: resolvedType,
        icon,
        color,
        url: data.url || '',
        imageUrl: data.imageUrl || null,
        password: data.password || null,
        meetingId: data.meetingId || null,
        quizId: data.quizId || null,
        relatedId: data.quizId || data.relatedId || null,
        serviceId: data.serviceId || null,
        roleId: data.roleId || null,
        roleTitle: data.roleTitle || null,
        serviceTitle: data.serviceTitle || null,
        serviceDate: data.serviceDate || null,
        churchId: data.churchId || null,
        testimonyId: data.testimonyId || data.relatedId || null,
        volunteerId: data.volunteerId || null,
        eventId: data.eventId || null,
        visitId: data.visitId || null,
        cellId: data.cellId || null,
        cellName: data.cellName || null,
        visitDate: data.visitDate || null,
        visitTime: data.visitTime || null,
        visitors: data.visitors || null,
        careCellTab: data.careCellTab || null,
        declinedByMemberName: data.declinedByMemberName || null,
        declinedByMemberPhone: data.declinedByMemberPhone || null,
        declineNotes: data.declineNotes || null,
        prayerId: data.prayerId || null,
        targetTab: data.targetTab || null,
        screen: data.screen || null,
        rawDate: data.createdAt?.toMillis?.() || (typeof data.createdAt === 'number' ? data.createdAt : (hasPendingWrite ? Date.now() : 0)),
      };
    };

    const db = getFirestore();
    const q = query(
      collection(db, 'churches', churchToQuery, 'broadcasts'),
      orderBy('createdAt', 'desc'),
      limit(20)
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        if (snapshot) {
          const list = snapshot.docs
            .map(doc => parseUpdateDoc(doc.id, doc.data(), Boolean((doc as any).metadata?.hasPendingWrites)))
            .filter(item => item !== null);
          setBroadcastsList(list);
        }
        setLoading(false);
      },
      (error) => {
        console.error('Error fetching broadcasts:', error);
        setLoading(false);
      }
    );

    const qRosterNotifs = query(
      collection(db, 'churches', churchToQuery, 'notifications'),
      orderBy('createdAt', 'desc'),
      limit(25)
    );

    const unsubscribeChurchNotifs = onSnapshot(
      qRosterNotifs,
      (snapshot) => {
        if (snapshot) {
          const list = snapshot.docs
            .map(doc => parseUpdateDoc(doc.id, doc.data(), Boolean((doc as any).metadata?.hasPendingWrites)))
            .filter(item => item !== null);
          setChurchNotifsList(list);
        }
      },
      (error) => {
        console.warn('Note: Roster notifications listener:', error);
      }
    );

    const currentMemberId = member?.id || user?.uid;
    let unsubscribeMemberNotifs = () => {};
    if (currentMemberId) {
      const qMemberNotifs = query(
        collection(db, 'churches', churchToQuery, 'members', currentMemberId, 'notifications'),
        orderBy('createdAt', 'desc'),
        limit(20)
      );

      unsubscribeMemberNotifs = onSnapshot(
        qMemberNotifs,
        (snapshot) => {
          if (snapshot) {
            const list = snapshot.docs
              .map(doc => parseUpdateDoc(doc.id, doc.data(), Boolean((doc as any).metadata?.hasPendingWrites)))
              .filter(item => item !== null);
            setMemberNotifsList(list);
          }
        },
        (error) => {
          console.warn('Note: Member notifications listener:', error);
        }
      );
    }

    const qMeetings = query(
      collection(db, 'churches', churchToQuery, 'online_meetings'),
      orderBy('createdAt', 'desc'),
      limit(10)
    );

    const unsubscribeMeetings = onSnapshot(
      qMeetings,
      (snapshot) => {
        if (snapshot) {
          const list = snapshot.docs.map(doc => {
            const data = doc.data();
            let dateStr = new Date().toISOString().split('T')[0];
            if (data.startTime && typeof data.startTime.toDate === 'function') {
              const dt = data.startTime.toDate();
              dateStr = dt.toLocaleDateString() + ' • ' + dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
            }
            
            return {
              id: doc.id,
              title: t('updates.newOnlineMeeting'),
              content: `${data.title || ''} ${t('updates.meetingScheduled')}`.trim(),
              date: dateStr,
              type: 'online_meeting',
              icon: Video,
              color: '#3B82F6',
              url: data.meetingLink || '',
              rawDate: data.createdAt?.toMillis?.() || 0
            };
          });
          setMeetingsList(list);
        }
      },
      (error) => {
        console.error('Error fetching meetings:', error);
      }
    );

    return () => { unsubscribe(); unsubscribeChurchNotifs(); unsubscribeMeetings(); unsubscribeMemberNotifs(); };
  }, [activeChurch?.id, member?.churchId, user?.phoneNumber, member?.phone, member?.id, user?.uid, isAdmin, showAdminView]);
  const allUpdates = dynamicUpdates;
  const visibleUpdates = allUpdates.filter(update => !deletedIds.includes(update.id));

  // Reset hasAutoOpened whenever route params change to allow new notification clicks to pop up
  useEffect(() => {
    setHasAutoOpened(false);
  }, [highlightId, highlightType]);

  // Route-triggered Auto Popup Highlights
  useEffect(() => {
    if (hasAutoOpened) return;
    if (!highlightType) return; // nothing to do

    // If we have a specific broadcast ID, try to find it in the loaded updates
    if (highlightId && allUpdates.length > 0) {
      const match = allUpdates.find(u => u.id === highlightId);
      if (match) {
        setSelectedUpdate(match);
        setHasAutoOpened(true);
        return;
      }
    }

    // Fallback: show a temp card based on type (handles the case where allUpdates not loaded yet,
    // or the broadcast was targeted to another user so it won't appear in list)
    if (!loading) {
      if (highlightType === 'birthday') {
        setSelectedUpdate({
          id: 'temp-bd',
          title: t('updates.birthdayTitle'),
          content: t('updates.birthdayMessage'),
          date: t('updates.today'),
          type: 'birthday',
          color: '#d97706'
        });
        setHasAutoOpened(true);
      } else if (highlightType === 'anniversary') {
        setSelectedUpdate({
          id: 'temp-ann',
          title: t('updates.anniversaryTitle'),
          content: t('updates.anniversaryMessage'),
          date: t('updates.today'),
          type: 'anniversary',
          color: '#be185d'
        });
        setHasAutoOpened(true);
      } else if (highlightType === 'baptism' || highlightType === 'celebration') {
        setSelectedUpdate({
          id: 'temp-cel',
          title: t('updates.baptismTitle'),
          content: t('updates.baptismMessage'),
          date: t('updates.today'),
          type: 'celebration',
          color: '#3b82f6'
        });
        setHasAutoOpened(true);
      }
    }
  }, [highlightId, highlightType, allUpdates, hasAutoOpened, loading]);

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#1a2d5a" />
      
      {/* ── Page Header Hero Card ── */}
      <LinearGradient 
        colors={['#2b52a1', '#1a3673']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.header}
      >
        <TouchableOpacity style={styles.backBtn} onPress={handleBack} hitSlop={{top:10, bottom:10, left:10, right:10}}>
          <ArrowLeft size={24} color="#fff" />
        </TouchableOpacity>
        
        <View style={StyleSheet.absoluteFillObject} pointerEvents="none">
          <View style={styles.headerCenter}>
            <Text style={styles.headerTitle}>{t('updates.title')}</Text>
            <Text style={styles.headerSub}>{t('updates.subtitle')}</Text>
          </View>
        </View>

        {visibleUpdates.length > 0 ? (
          <View style={styles.headerBadge}>
            <Bell size={18} color="#fff" />
            <View style={styles.badgeCircle}>
              <Text style={styles.headerBadgeTxt}>{visibleUpdates.length}</Text>
            </View>
          </View>
        ) : <View style={{ width: 40 }} />}
      </LinearGradient>

      <ScrollView style={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.content}>
          {loading && visibleUpdates.length === 0 ? (
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingVertical: 100 }}>
              <ActivityIndicator size="large" color="#f0b429" />
              <Text style={{ marginTop: 16, fontSize: 14, color: '#94a3b8' }}>{t('updates.loadingUpdates')}</Text>
            </View>
          ) : loading && visibleUpdates.length > 0 ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator size="small" color="#1a2d5a" />
              <Text style={styles.loadingTxt}>{t('updates.syncingAlerts')}</Text>
            </View>
          ) : null}

          {visibleUpdates.map((update) => (
            <SwipeableRow key={update.id} onDelete={() => handleDeleteUpdate(update.id)}>
              <TouchableOpacity 
                style={styles.updateCard}
                activeOpacity={0.7}
                onPress={() => {
                  if (update.type === 'song') {
                    navigation.navigate('Songs', { songId: update.relatedId });
                  } else if (update.type === 'promise') {
                    if (showAdminView) {
                      navigation.navigate('AdminRoot', { targetTab: 'Promises' });
                    } else {
                      navigation.navigate('Tabs', { screen: 'Promise' });
                    }
                  } else if (update.type === 'sermon') {
                    navigation.navigate('Sermons');
                  } else if (
                    update.type === 'quiz' ||
                    update.type === 'quiz_scheduled' ||
                    update.type === 'bible_quiz' ||
                    update.screen === 'BibleQuizDetail' ||
                    update.quizId
                  ) {
                    const qId = update.quizId || update.relatedId || update.id;
                    navigation.navigate('BibleQuizDetail', { quizId: qId, churchId: update.churchId });
                  } else if (update.type === 'event') {
                    navigation.navigate('Events');
                  } else if (update.type === 'admin_roster_alert') {
                    if (isAdmin) {
                      navigateToAdminTab('Service Roster', {
                        serviceId: update.serviceId,
                        roleId: update.roleId,
                        churchId: update.churchId,
                      });
                    } else {
                      setSelectedUpdate(update);
                    }
                  } else if (update.type === 'service_roster' || update.type === 'rehearsal_alert') {
                    navigation.navigate('MyService', {
                      serviceId: update.serviceId,
                      initialTab: 'roster',
                    });
                  } else if (
                    update.type === 'service_assignment' ||
                    update.type === 'service_responsibility_broadcast' ||
                    update.type === 'service_reminder'
                  ) {
                    navigation.navigate('MyService', {
                      serviceId: update.serviceId,
                      initialTab: 'responsibilities',
                    });
                  } else if (update.type === 'attendance') {
                    navigation.navigate('AttendanceScreen');
                  } else if (update.type === 'baptism_request_admin' || update.title?.includes('New Baptism Request')) {
                    if (isAdmin) {
                      navigateToAdminTab('Baptism', { churchId: update.churchId });
                    } else {
                      setSelectedUpdate(update);
                    }
                  } else if (
                    update.type === 'baptism_request_member' || 
                    update.type === 'baptism_request' || 
                    update.title?.includes('Baptism Request Update') ||
                    (update.type === 'baptism' && update.title?.includes('Baptism Request Approved'))
                  ) {
                    setSelectedUpdate(update);
                  } else if (
                    update.type === 'testimony_admin' ||
                    update.title?.includes('New Testimony Submitted')
                  ) {
                    if (isAdmin) {
                      navigateToAdminTab('Testimonies', {
                        testimonyId: update.testimonyId || update.relatedId || undefined,
                        churchId: update.churchId,
                      });
                    } else {
                      setSelectedUpdate(update);
                    }
                  } else if (
                    update.type === 'testimony_member_status' ||
                    update.type === 'testimony_published' ||
                    update.type === 'testimony'
                  ) {
                    if (update.testimonyId) {
                      navigation.navigate('TestimonyDetail', { testimonyId: update.testimonyId });
                    } else {
                      navigation.navigate('Testimonies', { initialTab: 'mine' });
                    }
                  } else if (
                    update.type === 'volunteer_application_admin' ||
                    update.title?.includes('New Volunteer Application')
                  ) {
                    if (isAdmin) {
                      navigateToAdminTab('Volunteer Management', { churchId: update.churchId });
                    } else {
                      setSelectedUpdate(update);
                    }
                  } else if (
                    update.type === 'volunteer_application_member' ||
                    update.type === 'volunteer_assignment' ||
                    update.type === 'volunteer_reminder' ||
                    update.type === 'volunteer_event_change' ||
                    update.type === 'volunteer'
                  ) {
                    if (update.eventId) {
                      navigation.navigate('EventDetails', { eventId: update.eventId });
                    } else {
                      navigation.navigate('Volunteer');
                    }
                  } else if (update.type === 'job_application_admin') {
                    if (isAdmin) {
                      navigateToAdminTab('Job Circle', { churchId: update.churchId });
                    } else {
                      setSelectedUpdate(update);
                    }
                  } else if (
                    update.type === 'job_opportunity_new' ||
                    update.type === 'job_application_member'
                  ) {
                    navigation.navigate('JobCircle');
                  } else if (update.type === 'kids_safety_admin') {
                    if (isAdmin) {
                      navigateToAdminTab('Kids Ministry', { churchId: update.churchId });
                    } else {
                      setSelectedUpdate(update);
                    }
                  } else if (
                    update.type === 'kids_check_in' ||
                    update.type === 'kids_check_out' ||
                    update.type === 'kids_absent'
                  ) {
                    navigation.navigate('KidsMinistry');
                  } else if (
                    update.type === 'matrimony_profile_admin' ||
                    update.type === 'matrimony_report_admin'
                  ) {
                    if (isAdmin) {
                      navigateToAdminTab('We Christian Matrimony', { churchId: update.churchId });
                    } else {
                      setSelectedUpdate(update);
                    }
                  } else {
                    setSelectedUpdate(update);
                  }
                }}
              >
                <View style={[styles.iconBox, { backgroundColor: update.color + '15' }]}>
                  <update.icon size={22} color={update.color} />
                </View>
                <View style={styles.updateInfo}>
                  <View style={styles.metaRow}>
                    <Text style={[styles.typeTag, { color: update.color }]}>{getTypeName(update.type)}</Text>
                    <Text style={styles.dateTxt}>{formatDateDisplay(update.date)}</Text>
                  </View>
                  <Text style={styles.updateTitle}>{update.title}</Text>
                  <Text style={styles.updateContent} numberOfLines={2}>{formatDatesInText(update.content)}</Text>
                </View>
              </TouchableOpacity>
            </SwipeableRow>
          ))}

          {visibleUpdates.length === 0 && !loading && (
            <View style={styles.emptyContainer}>
              <Bell size={48} color="#94a3b8" style={{ marginBottom: 12 }} />
              <Text style={styles.emptyText}>{t('updates.allCaughtUp')}</Text>
              <Text style={styles.emptySubText}>{t('updates.emptySub')}</Text>
            </View>
          )}
        </View>
      </ScrollView>

      {/* ── Visual Celebration & Details Modal ── */}
      <Modal
        visible={selectedUpdate !== null}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setSelectedUpdate(null)}
      >
        <TouchableOpacity 
          style={styles.modalOverlay} 
          activeOpacity={1} 
          onPress={() => setSelectedUpdate(null)}
        >
          <TouchableOpacity 
            activeOpacity={1} 
            style={[
              styles.modalCard,
              selectedUpdate?.type === 'birthday' && styles.modalCardBirthday,
              selectedUpdate?.type === 'anniversary' && styles.modalCardAnniversary,
              selectedUpdate?.type === 'celebration' && styles.modalCardCelebration,
              (selectedUpdate?.type === 'emergency' || selectedUpdate?.title?.includes('🚨')) && styles.modalCardEmergency
            ]}
          >
            {/* Modal Close Button */}
            <TouchableOpacity 
              style={[
                styles.modalCloseBtn,
                (selectedUpdate?.type === 'birthday' || selectedUpdate?.type === 'anniversary') && styles.modalCloseBtnGold
              ]} 
              onPress={() => setSelectedUpdate(null)}
            >
              <X size={20} color={
                selectedUpdate?.type === 'birthday' ? '#b45309' :
                selectedUpdate?.type === 'anniversary' ? '#be185d' : '#475569'
              } />
            </TouchableOpacity>

            {/* Modal Content */}
            {selectedUpdate?.type === 'birthday' ? (
              // --- 🎂 PREMIUM BIRTHDAY UI ---
              <View style={styles.celebrationContainer}>
                <View style={styles.balloonRow}>
                  <Text style={styles.emojiDecor}>🎈</Text>
                  <Text style={[styles.emojiDecor, { fontSize: 44, marginTop: -15 }]}>🎂</Text>
                  <Text style={styles.emojiDecor}>🎈</Text>
                </View>
                <Sparkles size={32} color="#f59e0b" style={styles.sparkleIcon} />
                <Text style={styles.celebrationTitleEn}>{t('updates.birthdayGreeting')}</Text>
                <Text style={styles.celebrationTitleTe}>{t('updates.birthdaySubGreeting')}</Text>
                <View style={styles.dividerGold} />
                
                <ScrollView style={styles.modalScroll} showsVerticalScrollIndicator={false}>
                  <Text style={styles.celebrationGreeting}>
                    {selectedUpdate?.content}
                  </Text>
                </ScrollView>

                <View style={styles.celebrationFooter}>
                  <Gift size={24} color="#b45309" />
                  <Text style={styles.footerBlessing}>{t('updates.birthdayBlessing')}</Text>
                </View>
              </View>
            ) : selectedUpdate?.type === 'anniversary' ? (
              // --- 💐 PREMIUM ANNIVERSARY UI ---
              <View style={styles.celebrationContainer}>
                <View style={styles.balloonRow}>
                  <Text style={styles.emojiDecor}>💖</Text>
                  <Text style={[styles.emojiDecor, { fontSize: 44, marginTop: -15 }]}>💐</Text>
                  <Text style={styles.emojiDecor}>💖</Text>
                </View>
                <Sparkles size={32} color="#be185d" style={styles.sparkleIcon} />
                <Text style={[styles.celebrationTitleEn, { color: '#be185d' }]}>{t('updates.anniversaryGreeting')}</Text>
                <Text style={[styles.celebrationTitleTe, { color: '#be185d' }]}>{t('updates.anniversarySubGreeting')}</Text>
                <View style={styles.dividerPink} />

                <ScrollView style={styles.modalScroll} showsVerticalScrollIndicator={false}>
                  <Text style={[styles.celebrationGreeting, { color: '#85144b' }]}>
                    {selectedUpdate?.content}
                  </Text>
                </ScrollView>

                <View style={styles.celebrationFooter}>
                  <Heart size={24} color="#be185d" strokeWidth={2} />
                  <Text style={[styles.footerBlessing, { color: '#be185d' }]}>{t('updates.anniversaryBlessing')}</Text>
                </View>
              </View>
            ) : (selectedUpdate?.type === 'celebration' || selectedUpdate?.type === 'baptism' || (selectedUpdate?.title?.includes('Baptism') && !selectedUpdate?.title?.includes('Update') && !selectedUpdate?.title?.includes('Request'))) ? (
              // --- 🎉 BAPTISM / CELEBRATION UI ---
              <View style={styles.celebrationContainer}>
                <View style={styles.balloonRow}>
                  <Text style={styles.emojiDecor}>🕊️</Text>
                  <Text style={[styles.emojiDecor, { fontSize: 44, marginTop: -15 }]}>🎉</Text>
                  <Text style={styles.emojiDecor}>🕊️</Text>
                </View>
                <Text style={[styles.celebrationTitleEn, { color: '#0284c7' }]}>{selectedUpdate?.title || t('updates.celebrationDefault')}</Text>
                <View style={[styles.dividerBlue, { backgroundColor: '#0284c7' }]} />

                <ScrollView style={[styles.modalScroll, { maxHeight: 400 }]} showsVerticalScrollIndicator={false}>
                  {selectedUpdate?.imageUrl && (
                    <Image source={{ uri: selectedUpdate.imageUrl }} style={styles.modalImage} resizeMode="cover" />
                  )}
                  <Text style={[styles.celebrationGreeting, { color: '#1e3a8a' }]}>
                    {formatDatesInText(selectedUpdate?.content)}
                  </Text>
                </ScrollView>

                <TouchableOpacity
                  style={[styles.joinLiveBtn, { backgroundColor: '#0284c7', marginTop: 14 }]}
                  onPress={() => {
                    const isAdm = showAdminView;
                    setSelectedUpdate(null);
                    if (isAdm) {
                      navigation.navigate('AdminRoot', { targetTab: 'Baptism' });
                    } else {
                      navigation.navigate('BaptismRequest');
                    }
                  }}
                >
                  <Text style={styles.joinLiveBtnTxt}>💧 View Baptism Request</Text>
                </TouchableOpacity>

                <View style={[styles.celebrationFooter, { borderTopColor: '#3b82f6' }]}>
                  <Text style={[styles.footerBlessing, { color: '#1e3a8a' }]}>{t('updates.baptismBlessing')}</Text>
                </View>
              </View>
            ) : (
              // --- 🚨 STANDARD / EMERGENCY BROADCAST UI ---
              <View style={styles.standardModalContainer}>
                <View style={styles.standardModalHeader}>
                  <View style={[
                    styles.stdIconBox, 
                    (selectedUpdate?.type === 'emergency' || selectedUpdate?.title?.includes('🚨') || selectedUpdate?.type === 'youtube_live' || selectedUpdate?.type === 'admin_roster_alert') && styles.stdIconBoxEmergency,
                    (selectedUpdate?.type === 'service_roster' || selectedUpdate?.type === 'service_reminder') && { backgroundColor: '#ECFDF5' },
                    (selectedUpdate?.type === 'service_assignment' || selectedUpdate?.type === 'service_responsibility_broadcast') && { backgroundColor: '#EFF6FF' },
                    selectedUpdate?.type === 'rehearsal_alert' && { backgroundColor: '#F3E8FF' }
                  ]}>
                    {selectedUpdate?.type === 'emergency' || selectedUpdate?.title?.includes('🚨') ? (
                      <AlertTriangle size={24} color="#ef4444" />
                    ) : selectedUpdate?.type === 'youtube_live' ? (
                      <Tv size={24} color="#ef4444" />
                    ) : selectedUpdate?.type === 'admin_roster_alert' ? (
                      <Layers size={24} color="#c0392b" />
                    ) : selectedUpdate?.type === 'service_roster' ? (
                      <Layers size={24} color="#059669" />
                    ) : selectedUpdate?.type === 'rehearsal_alert' ? (
                      <Music size={24} color="#7C3AED" />
                    ) : selectedUpdate?.type === 'service_assignment' ? (
                      <UserCheck size={24} color="#1a2d5a" />
                    ) : selectedUpdate?.type === 'service_responsibility_broadcast' ? (
                      <Zap size={24} color="#d97706" />
                    ) : (
                      <Bell size={24} color={selectedUpdate?.color || '#1a2d5a'} />
                    )}
                  </View>
                  <View style={styles.stdHeaderMeta}>
                    <Text style={[
                      styles.stdTypeTag,
                      (selectedUpdate?.type === 'emergency' || selectedUpdate?.title?.includes('🚨') || selectedUpdate?.type === 'youtube_live') && { color: '#ef4444' },
                      selectedUpdate?.type === 'admin_roster_alert' && { color: '#c0392b' },
                      (selectedUpdate?.type === 'service_roster' || selectedUpdate?.type === 'service_reminder') && { color: '#059669' },
                      selectedUpdate?.type === 'rehearsal_alert' && { color: '#7C3AED' },
                      (selectedUpdate?.type === 'service_assignment' || selectedUpdate?.type === 'service_responsibility_broadcast') && { color: '#1a2d5a' }
                    ]}>
                      {getTypeName(selectedUpdate?.type || 'announcement')}
                    </Text>
                    <Text style={styles.stdDateTxt}>{formatDateDisplay(selectedUpdate?.date)}</Text>
                  </View>
                </View>

                <Text style={[
                  styles.stdModalTitle,
                  (selectedUpdate?.type === 'emergency' || selectedUpdate?.title?.includes('🚨') || selectedUpdate?.type === 'youtube_live') && { color: '#b91c1c' }
                ]}>
                  {selectedUpdate?.title}
                </Text>

                <View style={styles.dividerStd} />

                <ScrollView style={[styles.modalScroll, { maxHeight: 400 }]} showsVerticalScrollIndicator={false}>
                  {selectedUpdate?.imageUrl && (
                    <Image source={{ uri: selectedUpdate.imageUrl }} style={styles.modalImage} resizeMode="cover" />
                  )}
                  <Text style={styles.stdModalContent}>
                    {selectedUpdate?.content}
                  </Text>
                </ScrollView>

                {selectedUpdate?.type === 'youtube_live' && (
                  <TouchableOpacity
                    style={styles.joinLiveBtn}
                    onPress={() => {
                    let liveUrl = selectedUpdate?.url || activeChurch?.socialLinks?.youtube;
                    if (liveUrl) {
                      let base = liveUrl.split('?')[0];
                      if (base.includes('@') && !base.includes('/live') && !base.includes('/streams')) {
                        base = base.endsWith('/') ? `${base}live` : `${base}/live`;
                      }
                      Linking.openURL(base).catch(err => console.error(err));
                    } else {
                      Alert.alert(t('updates.alerts.notConfiguredTitle'), t('updates.alerts.notConfiguredMsg'));
                    }
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>📺 {t('updates.joinLiveStream')}</Text>
                  </TouchableOpacity>
                )}

                {(selectedUpdate?.type === 'baptism_request_member' || selectedUpdate?.type === 'baptism_request' || selectedUpdate?.title?.includes('Baptism')) && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#0284c7', marginTop: 14 }]}
                    onPress={() => {
                      const isAdm = showAdminView;
                      setSelectedUpdate(null);
                      if (isAdm) {
                        navigation.navigate('AdminRoot', { targetTab: 'Baptism' });
                      } else {
                        navigation.navigate('BaptismRequest');
                      }
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>💧 View Baptism Request</Text>
                  </TouchableOpacity>
                )}

                {(selectedUpdate?.type === 'quiz' || selectedUpdate?.type === 'bible_quiz') && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#1a2d5a' }]}
                    onPress={() => {
                      const qId = selectedUpdate?.relatedId || selectedUpdate?.id;
                      const cId = selectedUpdate?.churchId;
                      setSelectedUpdate(null);
                      navigation.navigate('BibleQuizDetail', { quizId: qId, churchId: cId });
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>📖 Play Bible Quiz Now</Text>
                  </TouchableOpacity>
                )}

                {selectedUpdate?.type === 'admin_roster_alert' && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#c0392b', marginTop: 16 }]}
                    onPress={() => {
                      const sId = selectedUpdate?.serviceId;
                      const rId = selectedUpdate?.roleId;
                      setSelectedUpdate(null);
                      if (isAdmin && !showAdminView) setViewMode('admin');
                      setTimeout(() => {
                        navigation.navigate('AdminRoot', {
                          targetTab: 'Service Roster',
                          serviceId: sId,
                          roleId: rId,
                          timestamp: Date.now(),
                        });
                      }, isAdmin && !showAdminView ? 100 : 0);
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>📋 Open Service Roster</Text>
                  </TouchableOpacity>
                )}

                {(selectedUpdate?.type === 'service_roster' || selectedUpdate?.type === 'rehearsal_alert') && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#059669', marginTop: 16 }]}
                    onPress={() => {
                      const sId = selectedUpdate?.serviceId;
                      setSelectedUpdate(null);
                      navigation.navigate('MyService', {
                        serviceId: sId,
                        initialTab: 'roster',
                      });
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>📋 View Service Roster & Order</Text>
                  </TouchableOpacity>
                )}

                {(selectedUpdate?.type === 'service_assignment' || selectedUpdate?.type === 'service_responsibility_broadcast' || selectedUpdate?.type === 'service_reminder') && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#1a2d5a', marginTop: 16 }]}
                    onPress={() => {
                      const sId = selectedUpdate?.serviceId;
                      setSelectedUpdate(null);
                      navigation.navigate('MyService', {
                        serviceId: sId,
                        initialTab: 'responsibilities',
                      });
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>⚡ View Duties & Respond</Text>
                  </TouchableOpacity>
                )}

                {selectedUpdate?.type === 'care_cell_visit_declined' && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#e11d48', marginTop: 16 }]}
                    onPress={() => {
                      const cId = selectedUpdate?.cellId;
                      const vId = selectedUpdate?.visitId;
                      const cTab = selectedUpdate?.careCellTab || 'visits';
                      const chId = selectedUpdate?.churchId;
                      setSelectedUpdate(null);
                      navigateToAdminTab('Care Cells', {
                        careCellTab: cTab,
                        cellId: cId,
                        visitId: vId,
                        churchId: chId,
                      });
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>🏡 Open Visiting Schedule</Text>
                  </TouchableOpacity>
                )}

                {selectedUpdate?.type === 'prayer_request_public' && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#7c3aed', marginTop: 16 }]}
                    onPress={() => {
                      setSelectedUpdate(null);
                      navigation.navigate('PrayerWall', { tab: 'public_requests' });
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>🙏 Open Church Prayer Wall</Text>
                  </TouchableOpacity>
                )}

                {selectedUpdate?.type === 'prayer_request_member' && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#7c3aed', marginTop: 16 }]}
                    onPress={() => {
                      setSelectedUpdate(null);
                      navigation.navigate('PrayerWall', { tab: 'my_requests' });
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>🙏 View My Prayer Request</Text>
                  </TouchableOpacity>
                )}

                {selectedUpdate?.type === 'prayer_request_admin' && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#7c3aed', marginTop: 16 }]}
                    onPress={() => {
                      const chId = selectedUpdate?.churchId;
                      setSelectedUpdate(null);
                      navigateToAdminTab('Prayers', { churchId: chId });
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>🙏 Review Prayer Requests</Text>
                  </TouchableOpacity>
                )}

                {(selectedUpdate?.type === 'care_cell_visit' ||
                  selectedUpdate?.type === 'care_cell_meeting' ||
                  selectedUpdate?.type === 'care_cell_announcement' ||
                  selectedUpdate?.type === 'care_cell_prayer') && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#059669', marginTop: 16 }]}
                    onPress={() => {
                      const vId = selectedUpdate?.visitId;
                      const cId = selectedUpdate?.cellId;
                      const uType = selectedUpdate?.type;
                      setSelectedUpdate(null);
                      navigation.navigate('CareCell', {
                        initialTab:
                          uType === 'care_cell_visit'
                            ? 'visits'
                            : uType === 'care_cell_prayer'
                            ? 'prayers'
                            : uType === 'care_cell_announcement'
                            ? 'notices'
                            : 'gatherings',
                        visitId: vId,
                        cellId: cId,
                      });
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>
                      {selectedUpdate?.type === 'care_cell_visit'
                        ? '🏡 View & Confirm Visit Schedule'
                        : '🏡 Open Care Cell'}
                    </Text>
                  </TouchableOpacity>
                )}

                {(selectedUpdate?.type === 'testimony_admin' || selectedUpdate?.title?.includes('New Testimony Submitted')) && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#d97706', marginTop: 16 }]}
                    onPress={() => {
                      const tId = selectedUpdate?.testimonyId || selectedUpdate?.relatedId || undefined;
                      const chId = selectedUpdate?.churchId;
                      setSelectedUpdate(null);
                      navigateToAdminTab('Testimonies', { testimonyId: tId, churchId: chId });
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>✨ Review Testimonies</Text>
                  </TouchableOpacity>
                )}

                {(selectedUpdate?.type === 'testimony_member_status' || selectedUpdate?.type === 'testimony_published' || selectedUpdate?.type === 'testimony') && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#d97706', marginTop: 16 }]}
                    onPress={() => {
                      const tId = selectedUpdate?.testimonyId;
                      setSelectedUpdate(null);
                      if (tId) {
                        navigation.navigate('TestimonyDetail', { testimonyId: tId });
                      } else {
                        navigation.navigate('Testimonies', { initialTab: 'mine' });
                      }
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>✨ View Testimony</Text>
                  </TouchableOpacity>
                )}

                {(selectedUpdate?.type === 'volunteer_application_admin' || selectedUpdate?.title?.includes('New Volunteer Application')) && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#059669', marginTop: 16 }]}
                    onPress={() => {
                      const chId = selectedUpdate?.churchId;
                      setSelectedUpdate(null);
                      navigateToAdminTab('Volunteer Management', { churchId: chId });
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>🤝 Manage Volunteers</Text>
                  </TouchableOpacity>
                )}

                {(selectedUpdate?.type === 'volunteer_application_member' || selectedUpdate?.type === 'volunteer_assignment' || selectedUpdate?.type === 'volunteer_reminder' || selectedUpdate?.type === 'volunteer_event_change' || selectedUpdate?.type === 'volunteer') && (
                  <TouchableOpacity
                    style={[styles.joinLiveBtn, { backgroundColor: '#059669', marginTop: 16 }]}
                    onPress={() => {
                      const evId = selectedUpdate?.eventId;
                      setSelectedUpdate(null);
                      if (evId) {
                        navigation.navigate('EventDetails', { eventId: evId });
                      } else {
                        navigation.navigate('Volunteer');
                      }
                    }}
                  >
                    <Text style={styles.joinLiveBtnTxt}>🤝 View Volunteering</Text>
                  </TouchableOpacity>
                )}

                {selectedUpdate?.type === 'online_meeting' && (
                  <View style={{ marginTop: 14 }}>
                    {selectedUpdate?.password ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#F1F5F9', padding: 10, borderRadius: 10, marginBottom: 10, borderWidth: 1, borderColor: '#CBD5E1' }}>
                        <Text style={{ fontSize: 13, color: '#1E293B', fontWeight: '600' }}>
                          🔑 Passcode: <Text style={{ color: '#2563EB', fontWeight: '800' }}>{selectedUpdate.password}</Text>
                        </Text>
                        <TouchableOpacity
                          onPress={() => {
                            Clipboard.setString(selectedUpdate.password);
                            if (Platform.OS === 'android') {
                              ToastAndroid.show(`Passcode copied: ${selectedUpdate.password}`, ToastAndroid.SHORT);
                            }
                          }}
                          style={{ backgroundColor: '#2563EB', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6 }}
                        >
                          <Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>Copy</Text>
                        </TouchableOpacity>
                      </View>
                    ) : null}

                    <TouchableOpacity
                      style={[styles.joinLiveBtn, { backgroundColor: '#10B981' }]}
                      onPress={async () => {
                        const rawLink = selectedUpdate.url || selectedUpdate.meetingLink || selectedUpdate.link || '';
                        const pwd = selectedUpdate.password || '';
                        setSelectedUpdate(null);

                        if (!rawLink || !rawLink.trim()) {
                          Alert.alert('No Meeting Link', 'Meeting link is not available.');
                          return;
                        }

                        let cleanUrl = rawLink.trim();
                        if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
                          cleanUrl = `https://${cleanUrl}`;
                        }

                        const churchId = activeChurch?.id || selectedUpdate.churchId || member?.churchId;
                        const attendeeId = user?.uid || member?.id;
                        if (churchId && selectedUpdate.meetingId && attendeeId) {
                          firestore()
                            .collection('churches')
                            .doc(churchId)
                            .collection('online_meetings')
                            .doc(selectedUpdate.meetingId)
                            .collection('attendees')
                            .doc(attendeeId)
                            .set({
                              name: member?.name || user?.displayName || 'Church Member',
                              profilePhoto: (member as any)?.profilePhoto || (member as any)?.photoURL || user?.photoURL || null,
                              joinedAt: firestore.FieldValue.serverTimestamp()
                            }, { merge: true })
                            .catch(() => {});
                        }

                        const isZoom = cleanUrl.includes('zoom.us') || selectedUpdate.provider === 'zoom' || selectedUpdate.meetingType === 'zoom';
                        try {
                          if (isZoom) {
                            await openZoomMeeting({
                              meetingLink: cleanUrl,
                              meetingId: selectedUpdate.meetingId,
                              password: pwd,
                              userName: (member?.name || user?.displayName) || undefined
                            });
                          } else {
                            const canOpen = await Linking.canOpenURL(cleanUrl).catch(() => true);
                            if (canOpen) {
                              await Linking.openURL(cleanUrl);
                            } else {
                              Alert.alert('Error', `Cannot open meeting link: ${cleanUrl}`);
                            }
                          }
                        } catch (err) {
                          console.error('Could not open meeting link', err);
                          Alert.alert('Error', 'Could not open meeting link. Please make sure Google Meet or a browser is installed.');
                        }
                      }}
                    >
                      <Text style={styles.joinLiveBtnTxt}>🎥 ● Join Live Stream</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  header: {
    paddingTop: Platform.OS === 'ios' ? 56 : (StatusBar.currentHeight ?? 24) + 12,
    paddingHorizontal: 20,
    paddingBottom: 30,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    borderBottomLeftRadius: 30,
    borderBottomRightRadius: 30,
    minHeight: Platform.OS === 'ios' ? 140 : 120,
  },
  headerCenter: { flex: 1, justifyContent: 'flex-end', alignItems: 'center', paddingBottom: 24 },
  headerBadge: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.15)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
  },
  badgeCircle: {
    position: 'absolute',
    top: -2,
    right: -4,
    backgroundColor: '#ef4444',
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 4,
    borderWidth: 1.5,
    borderColor: '#1a3673',
  },
  headerBadgeTxt: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '900',
  },
  backBtn: { zIndex: 10, padding: 5, marginLeft: -8, marginBottom: 8 },
  headerTitle: { color: '#fff', fontSize: 20, fontWeight: '800', marginBottom: 2 },
  headerSub: { color: 'rgba(255,255,255,0.65)', fontSize: 11, fontWeight: '500' },
  
  scroll: { flex: 1 },
  content: { padding: 16, gap: 16 },
  
  loadingBox: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 10 },
  loadingTxt: { fontSize: 12, color: '#475569', fontWeight: '500' },

  updateCard: {
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 16,
    flexDirection: 'row',
    gap: 16,
    elevation: 2,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 10,
    borderWidth: 1,
    borderColor: '#f1f5f9'
  },
  iconBox: {
    width: 48,
    height: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center'
  },
  updateInfo: { flex: 1 },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  typeTag: { fontSize: 10, fontWeight: '800', letterSpacing: 0.5 },
  dateTxt: { fontSize: 11, color: '#94a3b8', fontWeight: '500' },
  updateTitle: { fontSize: 15, fontWeight: '700', color: '#1e293b', marginBottom: 4 },
  updateContent: { fontSize: 13, color: '#475569', lineHeight: 20 },

  // Interactive Modal Styles
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20
  },
  modalCard: {
    backgroundColor: '#fff',
    borderRadius: 24,
    width: '100%',
    maxHeight: '80%',
    padding: 24,
    elevation: 20,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 15,
    position: 'relative'
  },
  modalCardBirthday: {
    backgroundColor: '#fffdf5',
    borderWidth: 1.5,
    borderColor: '#f59e0b',
  },
  modalCardAnniversary: {
    backgroundColor: '#fffbfd',
    borderWidth: 1.5,
    borderColor: '#fda4af',
  },
  modalCardCelebration: {
    backgroundColor: '#f0f9ff',
    borderWidth: 1.5,
    borderColor: '#3b82f6',
  },
  modalCardEmergency: {
    borderLeftWidth: 6,
    borderLeftColor: '#ef4444',
  },
  modalCloseBtn: {
    position: 'absolute',
    right: 16,
    top: 16,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#f1f5f9',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 10
  },
  modalCloseBtnGold: {
    backgroundColor: '#fef3c7',
  },
  // Birthday & Anniversary Styles
  celebrationContainer: {
    alignItems: 'center',
    paddingTop: 10
  },
  balloonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 15,
    marginBottom: 10
  },
  emojiDecor: {
    fontSize: 32,
  },
  sparkleIcon: {
    marginBottom: 8
  },
  celebrationTitleEn: {
    fontSize: 20,
    fontWeight: '800',
    color: '#b45309',
    textAlign: 'center',
    fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif'
  },
  celebrationTitleTe: {
    fontSize: 14,
    fontWeight: '600',
    color: '#b45309',
    textAlign: 'center',
    marginTop: 4,
    fontStyle: 'italic'
  },
  dividerGold: {
    height: 2,
    backgroundColor: '#f59e0b',
    width: 80,
    marginVertical: 16,
    borderRadius: 1
  },
  dividerPink: {
    height: 2,
    backgroundColor: '#fda4af',
    width: 80,
    marginVertical: 16,
    borderRadius: 1
  },
  dividerBlue: {
    height: 2,
    backgroundColor: '#3b82f6',
    width: 80,
    marginVertical: 16,
    borderRadius: 1
  },
  modalScroll: {
    width: '100%',
    maxHeight: 400,
    marginVertical: 10
  },
  modalImage: {
    width: '100%',
    height: 220,
    borderRadius: 12,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0'
  },
  celebrationGreeting: {
    fontSize: 14,
    color: '#78350f',
    textAlign: 'center',
    lineHeight: 24,
    fontWeight: '600',
    paddingHorizontal: 8
  },
  celebrationFooter: {
    marginTop: 20,
    alignItems: 'center',
    gap: 8,
    borderTopWidth: 0.5,
    borderTopColor: '#f59e0b',
    paddingTop: 16,
    width: '100%'
  },
  footerBlessing: {
    fontSize: 11,
    color: '#78350f',
    fontWeight: '700',
    fontStyle: 'italic',
    textAlign: 'center'
  },
  // Standard Modal Styles
  standardModalContainer: {
    paddingTop: 8
  },
  standardModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 16
  },
  stdIconBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#f1f5f9',
    justifyContent: 'center',
    alignItems: 'center'
  },
  stdIconBoxEmergency: {
    backgroundColor: '#fee2e2',
  },
  stdHeaderMeta: {
    flex: 1
  },
  stdTypeTag: {
    fontSize: 11,
    fontWeight: '800',
    color: '#1a2d5a',
    letterSpacing: 0.5
  },
  stdDateTxt: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2
  },
  stdModalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#1e293b',
    lineHeight: 24,
    marginBottom: 12
  },
  dividerStd: {
    height: 1,
    backgroundColor: '#e2e8f0',
    marginBottom: 12
  },
  stdModalContent: {
    fontSize: 14,
    color: '#334155',
    lineHeight: 22
  },
  // Swipe to Delete Styles
  swipeContainer: {
    position: 'relative',
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#ef4444'
  },
  swipeBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#ef4444',
    justifyContent: 'center',
    paddingLeft: 24,
    borderRadius: 16
  },
  swipeBackdropContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  swipeBackdropTxt: {
    color: '#fff',
    fontWeight: '800',
    fontSize: 13,
    letterSpacing: 0.5
  },
  // Empty State Styles
  emptyContainer: {
    paddingVertical: 60,
    alignItems: 'center',
    justifyContent: 'center'
  },
  emptyText: {
    fontSize: 18,
    fontWeight: '800',
    color: '#334155',
    marginTop: 12,
    marginBottom: 6
  },
  emptySubText: {
    fontSize: 13,
    color: '#64748b',
    textAlign: 'center',
    paddingHorizontal: 30,
    lineHeight: 18
  },
  // YouTube Live Join Button
  joinLiveBtn: {
    backgroundColor: '#ef4444',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 16
  },
  joinLiveBtnTxt: {
    color: '#fff',
    fontWeight: '800',
    fontSize: 16,
    letterSpacing: 0.5
  }
});
