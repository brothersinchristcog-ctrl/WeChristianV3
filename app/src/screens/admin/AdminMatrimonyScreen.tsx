import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ChevronLeft,
  ChevronRight,
  Crown,
  Flag,
  HeartHandshake,
  Search,
  Trash2,
  User,
  UserPlus,
  X,
  XCircle,
} from 'lucide-react-native';
import { useIsFocused } from '@react-navigation/native';
import { AdminTabContext } from '../../context/AdminTabContext';
import { useChurch } from '../../context/ChurchContext';
import { useCareCellAdminTheme } from './care_cells/careCellTheme';
import CachedImage from '../../components/CachedImage';
import { getInstantMemory, loadWithInstantCache, makeScopedCacheKey } from '../../utils/instantCache';
import {
  AdminMatrimonyCounts,
  AdminMatrimonyProfileSummary,
  matrimonyApi,
} from '../../modules/matrimony';

const CORAL = '#E05A5A';
const GREEN = '#16A34A';
const AMBER = '#D97706';
const RED = '#DC2626';

type FilterTab = 'pending' | 'approved' | 'reported' | 'inactive' | 'draft' | 'all' | 'rejected';

const FILTER_TABS: { key: FilterTab; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Verified' },
  { key: 'draft', label: 'Draft' },
  { key: 'reported', label: 'Reported' },
  { key: 'inactive', label: 'Inactive' },
  { key: 'rejected', label: 'Rejected' },
];

export default function AdminMatrimonyScreen({ navigation }: any) {
  const { goBack, setActiveTab } = useContext(AdminTabContext);
  const { activeChurch } = useChurch();
  const isFocused = useIsFocused();
  const {
    isDark,
    screenBg,
    cardSurface,
    primaryText,
    secondaryText,
    borderColor,
    barStyle,
    scaleFont,
    appFontFamily,
  } = useCareCellAdminTheme();

  const [filter, setFilter] = useState<FilterTab>('all');
  const [counts, setCounts] = useState<AdminMatrimonyCounts>({
    total: 0,
    verified: 0,
    pending: 0,
    approved: 0,
    rejected: 0,
    draft: 0,
    correction_requested: 0,
    suspended: 0,
    inactive: 0,
    reported: 0,
    openReports: 0,
  });
  const [profiles, setProfiles] = useState<AdminMatrimonyProfileSummary[]>(() => {
    const cached = getInstantMemory<any>(makeScopedCacheKey('admin_matrimony_v1', activeChurch?.id || 'default', 'admin', 'all'));
    return cached?.profiles || [];
  });
  const [loading, setLoading] = useState(() => !getInstantMemory<any>(makeScopedCacheKey('admin_matrimony_v1', activeChurch?.id || 'default', 'admin', 'all')));
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [plansModalVisible, setPlansModalVisible] = useState(false);
  const [testAction, setTestAction] = useState<'seed' | 'delete' | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchProfiles = useCallback(
    async (targetFilter: FilterTab, silent = false, search?: string) => {
      const cacheKey = makeScopedCacheKey(
        'admin_matrimony_v1',
        activeChurch?.id || 'default',
        'admin',
        search ? `${targetFilter}_${search}` : targetFilter
      );
      const mem = getInstantMemory<{ counts?: AdminMatrimonyCounts; profiles: AdminMatrimonyProfileSummary[] }>(cacheKey);
      if (mem) {
        if (mem.counts) setCounts(mem.counts);
        setProfiles(mem.profiles || []);
        setLoading(false);
      } else if (!silent) {
        setLoading(true);
      }
      setErrorMsg(null);
      try {
        await loadWithInstantCache(
          cacheKey,
          async () => {
            const res = await matrimonyApi.getAdminProfiles(targetFilter, search, activeChurch?.id);
            return { counts: res.counts, profiles: res.profiles || [] };
          },
          (payload) => {
            if (!mountedRef.current) return;
            if (payload.counts) setCounts(payload.counts);
            setProfiles(payload.profiles || []);
            setLoading(false);
          },
          { ttlMs: 5 * 60 * 1000, freshSkipMs: 0 }
        );
      } catch (err: any) {
        console.warn('AdminMatrimony fetch error:', err);
        if (mountedRef.current) setErrorMsg(err?.message || 'Unable to load We Christian Matrimony profiles.');
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [activeChurch?.id]
  );

  useEffect(() => {
    if (!isFocused) return;
    const trimmed = searchQuery.trim();
    const timer = setTimeout(() => {
      fetchProfiles(filter, Boolean(trimmed), trimmed || undefined);
    }, trimmed ? 280 : 0);
    return () => clearTimeout(timer);
  }, [isFocused, filter, searchQuery, fetchProfiles]);

  const handleBackPress = () => {
    if (goBack) {
      goBack();
    } else if (setActiveTab) {
      setActiveTab(0);
    } else if (navigation?.goBack) {
      navigation.goBack();
    }
  };

  const filteredProfiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter((p: any) => {
      const fallbackCode = `WCM${String(p.uid || '').slice(0, 7).toUpperCase()}`;
      const haystack = [
        p.uid,
        p.matrimonyId,
        p.matrimonyId ? String(p.matrimonyId).replace(/^RM(\d+)/i, 'WCM$1') : '',
        p.profileCode,
        fallbackCode,
        p.displayName,
        p.location?.city,
        p.location?.village,
        p.location?.state,
        p.faithSummary?.denomination,
        p.career?.profession,
        p.motherTongue,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [profiles, searchQuery]);

  const getStatusMeta = (status?: string) => {
    if (status === 'approved') {
      return {
        label: 'Verified',
        color: GREEN,
        bg: isDark ? 'rgba(22, 163, 74, 0.2)' : '#DCFCE7',
      };
    }
    if (status === 'inactive' || status === 'suspended') {
      return {
        label: 'Inactive',
        color: '#B45309',
        bg: isDark ? 'rgba(217, 119, 6, 0.22)' : '#FEF3C7',
      };
    }
    if (status === 'deleted') {
      return {
        label: 'Deleted',
        color: RED,
        bg: isDark ? 'rgba(220, 38, 38, 0.2)' : '#FEE2E2',
      };
    }
    if (status === 'rejected') {
      return {
        label: 'Rejected',
        color: RED,
        bg: isDark ? 'rgba(220, 38, 38, 0.2)' : '#FEE2E2',
      };
    }
    if (status === 'pending') {
      return {
        label: 'Pending',
        color: AMBER,
        bg: isDark ? 'rgba(217, 119, 6, 0.22)' : '#FEF3C7',
      };
    }
    return {
      label: (status || 'draft').toUpperCase(),
      color: secondaryText,
      bg: isDark ? '#27272A' : '#F1F5F9',
    };
  };

  const renderProfileCard = ({ item }: { item: AdminMatrimonyProfileSummary }) => {
    const photoUrl = item.signedProfilePhoto || item.signedPhoto || null;
    const statusMeta = getStatusMeta(item.profileStatus);
    const totalPhotos = (photoUrl ? 1 : 0) + (item.gallery?.length || 0);
    const profileCode = String(
      item.matrimonyId || item.profileCode || `WCM${item.uid.slice(0, 7).toUpperCase()}`
    )
      .trim()
      .toUpperCase()
      .replace(/^RM(\d+)/, 'WCM$1');
    const baptizedLabel =
      item.faithSummary?.baptized === true
        ? 'Baptized: Yes'
        : item.faithSummary?.baptized === false
        ? 'Baptized: No'
        : null;

    return (
      <TouchableOpacity
        style={[
          styles.card,
          {
            backgroundColor: cardSurface,
            borderColor,
          },
        ]}
        activeOpacity={0.82}
        onPress={() =>
          navigation.navigate('AdminMatrimonyProfileDetail', {
            targetUid: item.uid,
            profileCode,
          })
        }
      >
        <View style={styles.cardTopRow}>
          <View style={styles.avatarCol}>
            {photoUrl ? (
              <CachedImage uri={photoUrl} style={styles.avatar} resizeMode="cover" />
            ) : (
              <View style={[styles.avatarPlaceholder, { backgroundColor: isDark ? '#27272A' : '#F1F5F9' }]}>
                <User size={26} color={secondaryText} />
              </View>
            )}
            <Text
              style={[
                styles.profileCodeText,
                { color: secondaryText, fontFamily: appFontFamily },
              ]}
              numberOfLines={1}
            >
              {profileCode}
            </Text>
          </View>

          <View style={styles.cardInfoCol}>
            <View style={styles.cardTitleRow}>
              <Text
                style={[
                  styles.cardName,
                  { color: primaryText, fontFamily: appFontFamily, fontSize: scaleFont(15.5) },
                ]}
                numberOfLines={1}
              >
                {item.displayName || 'Church Member'}
              </Text>
              {item.profileStatus !== 'approved' ? (
                <View style={[styles.statusBadge, { backgroundColor: statusMeta.bg }]}>
                  <Text style={[styles.statusBadgeText, { color: statusMeta.color }]}>
                    {statusMeta.label}
                  </Text>
                </View>
              ) : null}
            </View>

            <Text
              style={[
                styles.cardSub,
                { color: secondaryText, fontFamily: appFontFamily, fontSize: scaleFont(12.5) },
              ]}
              numberOfLines={1}
            >
              {[
                item.age ? `${item.age} yrs` : null,
                item.gender,
                item.motherTongue,
              ]
                .filter(Boolean)
                .join(' • ') || 'Profile details'}
            </Text>

            <Text
              style={[
                styles.cardSub,
                { color: secondaryText, fontFamily: appFontFamily, fontSize: scaleFont(12) },
              ]}
              numberOfLines={1}
            >
              {[
                item.career?.profession,
                item.location?.city || item.location?.state,
              ]
                .filter(Boolean)
                .join(' • ') || 'Location & career'}
            </Text>

            <View style={styles.metaPillsRow}>
              <View style={[styles.metaChip, { backgroundColor: isDark ? '#27272A' : '#F8FAFC', borderColor }]}>
                <Text style={[styles.metaChipText, { color: primaryText }]}>
                  {item.profileCompletion ?? 0}% complete
                </Text>
              </View>
              <View style={[styles.metaChip, { backgroundColor: isDark ? '#27272A' : '#F8FAFC', borderColor }]}>
                <Text style={[styles.metaChipText, { color: primaryText }]}>
                  {totalPhotos} {totalPhotos === 1 ? 'photo' : 'photos'}
                </Text>
              </View>
              {baptizedLabel ? (
                <View style={[styles.metaChip, { backgroundColor: isDark ? '#27272A' : '#F8FAFC', borderColor }]}>
                  <Text style={[styles.metaChipText, { color: primaryText }]}>{baptizedLabel}</Text>
                </View>
              ) : null}
              {(item.totalReportCount ?? 0) > 0 ? (
                <View
                  style={[
                    styles.metaChip,
                    {
                      backgroundColor: isDark ? 'rgba(220,38,38,0.2)' : '#FEF2F2',
                      borderColor: '#FCA5A5',
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                    },
                  ]}
                >
                  <Flag size={10.5} color={RED} />
                  <Text style={[styles.metaChipText, { color: RED, fontWeight: '800' }]}>
                    {(item.openReportCount ?? 0) > 0
                      ? `${item.openReportCount} Open Report${item.openReportCount === 1 ? '' : 's'}`
                      : `${item.totalReportCount} Report${item.totalReportCount === 1 ? '' : 's'}`}
                  </Text>
                </View>
              ) : null}
            </View>

            {item.latestReport ? (
              <Text
                style={[styles.reportPreviewText, { fontFamily: appFontFamily }]}
                numberOfLines={1}
              >
                Reported: {item.latestReport.category}
              </Text>
            ) : (item.profileStatus === 'inactive' || item.profileStatus === 'suspended') &&
              item.inactiveReason ? (
              <Text
                style={[styles.inactivePreviewText, { fontFamily: appFontFamily }]}
                numberOfLines={1}
              >
                Inactive: {item.inactiveReason}
              </Text>
            ) : item.profileStatus === 'deleted' && item.deletionReason ? (
              <Text
                style={[styles.reportPreviewText, { fontFamily: appFontFamily }]}
                numberOfLines={1}
              >
                Deleted Reason: {item.deletionReason}
              </Text>
            ) : null}
          </View>

          <ChevronRight size={20} color={secondaryText} />
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: screenBg }]}>
      <StatusBar barStyle="light-content" />

      {/* Hero Header (Standardized Navy Hero matching other Admin tabs) */}
      <View style={styles.hero}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 1, paddingRight: 4 }}>
            <TouchableOpacity
              onPress={handleBackPress}
              style={{ flexDirection: 'row', alignItems: 'center' }}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <ChevronLeft size={20} color="#fff" style={{ marginLeft: -6, marginRight: 2 }} />
              <Text style={{ color: '#fff', fontSize: 14, fontWeight: '600' }}>Back</Text>
            </TouchableOpacity>
            <Text style={[styles.heroTitle, { marginHorizontal: 8, opacity: 0.4 }]}>|</Text>
            <Text style={[styles.heroTitle, { flexShrink: 1 }]} numberOfLines={1} adjustsFontSizeToFit>
              We Christian Matrimony
            </Text>
          </View>

          <TouchableOpacity
            style={styles.heroActionBtn}
            onPress={() => setPlansModalVisible(true)}
            activeOpacity={0.85}
          >
            <Crown size={15} color="#1a2d5a" strokeWidth={2.5} />
            <Text style={styles.heroActionBtnTxt}>Plans</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Filter Tabs */}
      <View style={[styles.tabRowWrap, { borderBottomColor: borderColor }]}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabRowScroll}
        >
          {FILTER_TABS.map((tab) => {
            const active = filter === tab.key;
            const badgeCount =
              tab.key === 'pending'
                ? counts.pending
                : tab.key === 'approved'
                ? counts.verified
                : tab.key === 'reported'
                ? counts.reported
                : tab.key === 'inactive'
                ? counts.inactive
                : tab.key === 'draft'
                ? counts.draft
                : tab.key === 'rejected'
                ? counts.rejected
                : counts.total + (counts.draft || 0);
            return (
              <TouchableOpacity
                key={tab.key}
                style={[
                  styles.filterTab,
                  active && { borderBottomColor: CORAL, borderBottomWidth: 2.5 },
                ]}
                onPress={() => setFilter(tab.key)}
              >
                <Text
                  style={[
                    styles.filterTabText,
                    {
                      color: active ? CORAL : secondaryText,
                      fontWeight: active ? '800' : '600',
                      fontFamily: appFontFamily,
                    },
                  ]}
                >
                  {tab.label} ({badgeCount})
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* Search Bar */}
      <View style={[styles.searchBox, { backgroundColor: cardSurface, borderColor }]}>
        <Search size={17} color={secondaryText} />
        <TextInput
          style={[styles.searchInput, { color: primaryText, fontFamily: appFontFamily }]}
          placeholder="Search by name, profile ID, city, profession..."
          placeholderTextColor={secondaryText}
          value={searchQuery}
          onChangeText={setSearchQuery}
        />
        {Boolean(searchQuery) && (
          <TouchableOpacity onPress={() => setSearchQuery('')}>
            <X size={16} color={secondaryText} />
          </TouchableOpacity>
        )}
      </View>

      {/* Test Users Controls */}
      <View style={styles.testUsersRow}>
        <TouchableOpacity
          style={[
            styles.testUserBtn,
            styles.testUserAddBtn,
            testAction !== null && { opacity: 0.6 },
          ]}
          disabled={testAction !== null}
          activeOpacity={0.85}
          onPress={() => {
            Alert.alert(
              'Add Test Users',
              'This will create 30 test Matrimony profiles so you can test matching, interests, and chat features. Continue?',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Add 30 Users',
                  onPress: async () => {
                    setTestAction('seed');
                    try {
                      const res = await matrimonyApi.seedTestUsers(activeChurch?.id);
                      Alert.alert(
                        'Test Users Created',
                        `Added ${res.createdCount} test profiles (${res.maleCount} Male, ${res.femaleCount} Female).`
                      );
                      fetchProfiles(filter, true, searchQuery);
                    } catch (err: any) {
                      Alert.alert(
                        'Failed to Add Test Users',
                        err?.message || 'Unable to create test users right now.'
                      );
                    } finally {
                      if (mountedRef.current) setTestAction(null);
                    }
                  },
                },
              ]
            );
          }}
        >
          {testAction === 'seed' ? (
            <ActivityIndicator size="small" color="#1a2d5a" />
          ) : (
            <UserPlus size={14} color="#1a2d5a" />
          )}
          <Text style={styles.testUserAddTxt}>
            {testAction === 'seed' ? 'Adding...' : 'Add Test Users (30)'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.testUserBtn,
            styles.testUserDelBtn,
            testAction !== null && { opacity: 0.6 },
          ]}
          disabled={testAction !== null}
          activeOpacity={0.85}
          onPress={() => {
            Alert.alert(
              'Delete Test Users',
              'This will permanently remove all test Matrimony users created for testing. Real member profiles are not affected. Continue?',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Delete Test Users',
                  style: 'destructive',
                  onPress: async () => {
                    setTestAction('delete');
                    try {
                      const res = await matrimonyApi.deleteTestUsers(activeChurch?.id);
                      Alert.alert(
                        'Test Users Removed',
                        `Deleted ${res.deletedUsers} test user(s).`
                      );
                      fetchProfiles(filter, true, searchQuery);
                    } catch (err: any) {
                      Alert.alert(
                        'Failed to Delete Test Users',
                        err?.message || 'Unable to delete test users right now.'
                      );
                    } finally {
                      if (mountedRef.current) setTestAction(null);
                    }
                  },
                },
              ]
            );
          }}
        >
          {testAction === 'delete' ? (
            <ActivityIndicator size="small" color={RED} />
          ) : (
            <Trash2 size={14} color={RED} />
          )}
          <Text style={styles.testUserDelTxt}>
            {testAction === 'delete' ? 'Deleting...' : 'Clear Test Users'}
          </Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={CORAL} />
          <Text style={[styles.loadingTxt, { color: secondaryText, fontFamily: appFontFamily }]}>
            Loading Matrimony profiles...
          </Text>
        </View>
      ) : errorMsg ? (
        <View style={styles.centerBox}>
          <XCircle size={34} color={RED} />
          <Text style={[styles.errorTxt, { color: primaryText, fontFamily: appFontFamily }]}>
            {errorMsg}
          </Text>
          <TouchableOpacity style={styles.retryBtn} onPress={() => fetchProfiles(filter)}>
            <Text style={styles.retryBtnTxt}>Try Again</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={filteredProfiles}
          keyExtractor={(item) => item.uid}
          renderItem={renderProfileCard}
          contentContainerStyle={styles.listContent}
          initialNumToRender={10}
          maxToRenderPerBatch={8}
          windowSize={7}
          removeClippedSubviews={Platform.OS === 'android'}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                fetchProfiles(filter, true);
              }}
              colors={[CORAL]}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <HeartHandshake size={38} color={secondaryText} />
              <Text style={[styles.emptyTitle, { color: primaryText, fontFamily: appFontFamily }]}>
                No {filter === 'all' ? '' : filter === 'approved' ? 'verified ' : `${filter} `}profiles
              </Text>
              <Text style={[styles.emptySub, { color: secondaryText, fontFamily: appFontFamily }]}>
                Profiles submitted by church members after photo upload and interests will appear here for review.
              </Text>
            </View>
          }
        />
      )}

      {plansModalVisible && (() => {
        const AdminMatrimonyPlansModal = require('./AdminMatrimonyPlansModal').default;
        return (
          <AdminMatrimonyPlansModal
            visible={plansModalVisible}
            onClose={() => setPlansModalVisible(false)}
            profiles={profiles}
          />
        );
      })()}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#EDE8DC' },
  hero: {
    backgroundColor: '#1a2d5a',
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 12,
    marginBottom: 8,
  },
  heroTitle: {
    color: '#fff',
    fontSize: 20,
    fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
    fontWeight: '600',
    letterSpacing: -0.5,
  },
  heroActionBtn: {
    backgroundColor: '#C9A84C',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    shadowColor: '#C9A84C',
    shadowOpacity: 0.3,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  heroActionBtnTxt: {
    color: '#1a2d5a',
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerSideLeft: {
    minWidth: 78,
    alignItems: 'flex-start',
  },
  headerSideRight: {
    minWidth: 78,
    alignItems: 'flex-end',
  },
  backBtn: {
    padding: 4,
  },
  headerTitle: {
    fontWeight: '800',
  },
  plansBtnShadow: {
    borderRadius: 20,
    shadowColor: '#8A1F52',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.24,
    shadowRadius: 6,
    elevation: 3,
  },
  plansBtnGradient: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 7.5,
    borderRadius: 20,
  },
  plansBtnTxt: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  tabRowWrap: {
    borderBottomWidth: 1,
  },
  tabRowScroll: {
    flexDirection: 'row',
    paddingHorizontal: 12,
    gap: 6,
  },
  filterTab: {
    paddingVertical: 11,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  filterTabText: {
    fontSize: 12.5,
  },
  reportPreviewText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: RED,
    marginTop: 3,
  },
  inactivePreviewText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: AMBER,
    marginTop: 3,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 12,
    marginBottom: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    paddingVertical: 2,
  },
  listContent: {
    padding: 16,
    gap: 12,
    paddingBottom: 40,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarCol: {
    width: 68,
    alignItems: 'center',
    gap: 4,
  },
  avatar: {
    width: 60,
    height: 60,
    borderRadius: 30,
  },
  avatarPlaceholder: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileCodeText: {
    fontSize: 10.5,
    fontWeight: '600',
    textAlign: 'center',
  },
  cardInfoCol: {
    flex: 1,
    gap: 3,
  },
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardName: {
    flex: 1,
    fontWeight: '800',
  },
  statusBadge: {
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  cardSub: {
    fontWeight: '500',
  },
  metaPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  metaChip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  metaChipText: {
    fontSize: 11,
    fontWeight: '600',
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
  },
  loadingTxt: {
    fontSize: 14,
    fontWeight: '600',
  },
  errorTxt: {
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'center',
  },
  retryBtn: {
    backgroundColor: CORAL,
    paddingHorizontal: 22,
    paddingVertical: 10,
    borderRadius: 20,
  },
  retryBtnTxt: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 13.5,
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 56,
    paddingHorizontal: 28,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  emptySub: {
    fontSize: 13.5,
    textAlign: 'center',
    lineHeight: 20,
  },
  testUsersRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 14,
    marginBottom: 10,
  },
  testUserBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  testUserAddBtn: {
    backgroundColor: '#C9A84C',
    borderColor: '#B8963A',
  },
  testUserAddTxt: {
    color: '#1a2d5a',
    fontSize: 12.5,
    fontWeight: '800',
  },
  testUserDelBtn: {
    backgroundColor: '#FFFFFF',
    borderColor: 'rgba(220, 38, 38, 0.35)',
  },
  testUserDelTxt: {
    color: RED,
    fontSize: 12.5,
    fontWeight: '700',
  },
});
